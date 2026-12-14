// Peer keys travel on the room-authenticated signaling connection. Only the
// two browsers derive the traffic key. Every attempt gets a fresh key pair.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true});
const curve = {name:'ECDH', namedCurve:'P-256'};
const MAX_FRAME = 16384;
const MAX_QUEUE = 2 * 1024 * 1024;

export async function relayOffer() {
    const keys = await crypto.subtle.generateKey(curve, false, ['deriveKey']);
    const bytes = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
    return {privateKey:keys.privateKey, publicKey:btoa(String.fromCharCode(...bytes))};
}

export async function relayCipher(offer, reply, self) {
    const {own, remote, side, roomId, peerId, pair} = reply;
    if (own !== offer.publicKey || own === remote || ![0,1].includes(side)) throw Error('Invalid relay pairing');
    const pub = await crypto.subtle.importKey('raw', Uint8Array.from(atob(remote), c=>c.charCodeAt(0)),
        curve, false, []);
    const key = await crypto.subtle.deriveKey({name:'ECDH',public:pub}, offer.privateKey,
        {name:'AES-GCM',length:256}, false, ['encrypt','decrypt']);
    const ids = side===0 ? [self,peerId] : [peerId,self];
    const additionalData = encoder.encode(JSON.stringify(['watch-v1',roomId,pair,...ids]));
    // Ordered, reliable lanes use implicit counters. Swaps, gaps and replays
    // fail authentication. Never reuse a key on a replacement connection.
    const sequence = [0,0,0,0];
    function params(sender,lane) {
        if (lane!==0 && lane!==1) throw Error('Invalid lane');
        const slot = sender*2+lane;
        const iv = new Uint8Array(12);
        iv[0] = slot;
        if (sequence[slot] >= 2**32) throw Error('Relay sequence exhausted');
        new DataView(iv.buffer).setUint32(8,sequence[slot]++);
        return {name:'AES-GCM',iv,additionalData};
    }
    return {
        seal:(lane,bytes)=>crypto.subtle.encrypt(params(side,lane),key,bytes),
        open:(lane,bytes)=>crypto.subtle.decrypt(params(1-side,lane),key,bytes)
    };
}

// Bulk uses its own socket so queued media cannot delay playback commands.
// Each direction has bounded crypto work as well as a socket high watermark.
export function connectRelay(offer,reply,self,onReady,onClosed) {
    const sockets=[], channels=[];
    const lanes=[0,1].map(()=>({out:Promise.resolve(),in:Promise.resolve(),
        writing:0,reading:0,writes:0,reads:0}));
    let stopped=false, opened=0, wake, cipher, poll;
    const paired = new Promise(resolve=>{wake=resolve});
    const timeout=setTimeout(close,12000);
    function close() {
        if (stopped) return;
        stopped=true;
        clearTimeout(timeout);
        clearTimeout(poll);
        wake();
        for (const ws of sockets) ws.close();
        for (const ch of channels) ch?.onclose?.();
        onClosed();
    }
    function failed(error) {
        if (!stopped) console.warn('Encrypted media link failed',error.name);
        close();
    }
    function watchBuffer() {
        const ch=channels[0];
        if (stopped || poll || ch.bufferedAmount<=ch.bufferedAmountLowThreshold) return;
        poll=setTimeout(()=>{
            poll=null;
            if (ch.bufferedAmount>ch.bufferedAmountLowThreshold) return watchBuffer();
            ch.onbufferedamountlow?.();
            ch.dispatchEvent(new Event('bufferedamountlow'));
        },20);
    }

    class Channel extends EventTarget {
        constructor(kind) {
            super();
            this.kind=kind;
            this.lane=kind===0 ? 0 : 1;
            this.protocol=kind===2 ? 'playback-v1' : '';
            this.ordered=true;
            this.maxRetransmits=this.maxPacketLifeTime=null;
            this.bufferedAmountLowThreshold=0;
        }
        get readyState() { return stopped ? 'closed' : 'open'; }
        get bufferedAmount() { return lanes[this.lane].writing+sockets[this.lane].bufferedAmount; }
        close() { close(); }
        send(data) {
            if (stopped) throw new DOMException('Closed relay','InvalidStateError');
            const lane=this.lane, q=lanes[lane];
            const binary=data instanceof ArrayBuffer;
            const bytes=binary ? new Uint8Array(data) : encoder.encode(data);
            if ((binary && lane!==0) || bytes.length>MAX_FRAME) throw RangeError('Invalid relay frame');
            const size=bytes.length+17;
            if (q.writes>=1024 || this.bufferedAmount+size>MAX_QUEUE)
                throw new DOMException('Relay busy','OperationError');
            const plain=new Uint8Array(bytes.length+1);
            plain[0]=binary ? 1 : this.kind;
            plain.set(bytes,1);
            q.writing+=size;
            q.writes++;
            q.out=q.out.then(async()=>{
                if (stopped) return;
                const encrypted=await cipher.seal(lane,plain);
                if (!stopped) sockets[lane].send(encrypted);
            }).catch(failed).finally(()=>{q.writing-=size; q.writes--});
            if (!lane) watchBuffer();
        }
    }
    function receive(lane,data) {
        const q=lanes[lane];
        if (!(data instanceof ArrayBuffer) || data.byteLength<17 || data.byteLength>MAX_FRAME+17 ||
            q.reading+data.byteLength>MAX_QUEUE || q.reads>=1024) return close();
        q.reading+=data.byteLength;
        q.reads++;
        q.in=q.in.then(async()=>{
            await paired;
            if (stopped) return;
            const plain=new Uint8Array(await cipher.open(lane,data));
            if (stopped) return;
            const kind=plain[0];
            if (kind>3 || (kind>>1)!==lane) return close();
            const ch=channels[kind===1 ? 0 : kind];
            ch.onmessage?.({data:kind===1 ? plain.buffer.slice(1) : decoder.decode(plain.subarray(1))});
        }).catch(failed).finally(()=>{q.reading-=data.byteLength; q.reads--});
    }
    async function start() {
        cipher=await relayCipher(offer,reply,self);
        if (stopped) return;
        for (const lane of [0,1]) {
            const ws=new WebSocket(reply.url);
            sockets.push(ws);
            ws.binaryType='arraybuffer';
            ws.onclose=ws.onerror=close;
            ws.onopen=()=>{if (!stopped) ws.send(reply.tickets[lane])};
            let ready=false;
            ws.onmessage=({data})=>{
                if (stopped) return;
                if (ready) return receive(lane,data);
                if (data!=='READY') return close();
                ready=true;
                if (++opened===2) {
                    clearTimeout(timeout);
                    channels[0]=new Channel(0);
                    channels[2]=new Channel(2);
                    channels[3]=new Channel(3);
                    try {
                        onReady({bulk:channels[0],control:channels[2],sync:channels[3]});
                        wake();
                    } catch (error) { failed(error); }
                }
            };
        }
    }
    start().catch(failed);
    return {close};
}
