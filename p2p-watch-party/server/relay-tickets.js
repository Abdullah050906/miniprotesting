const {createHmac,randomBytes,timingSafeEqual} = require('node:crypto');

function signingKey(secret) {
    if (!secret || !/^[A-Za-z0-9_-]{43}$/.test(secret)) throw Error('Set a random 32-byte base64url WATCH_RELAY_SECRET');
    return Buffer.from(secret,'base64url');
}

const sign = (key,body) => createHmac('sha256',key).update(body).digest('base64url');

function verifyTicket(key,ticket) {
    const parts = /^([\w-]{32})\.([0-3])\.(\d{13})\.([\w-]{43})$/.exec(ticket);
    if (!parts) return;
    const [,pair,slot,expiry,signature] = parts;
    if (+expiry <= Date.now()) return;
    const expected = sign(key,pair+'.'+slot+'.'+expiry);
    if (timingSafeEqual(Buffer.from(signature),Buffer.from(expected))) return {pair,slot:+slot,expiry:+expiry};
}

// The signaling service authenticates public keys and authorizes a pair.
// No relay connections or data flow through this process.
function relayBroker(url,secret) {
    if (!url) return null;
    const endpoint=new URL(url);
    if (!(endpoint.protocol==='wss:' || endpoint.protocol==='ws:' && endpoint.hostname==='127.0.0.1')
        || endpoint.origin !== url) throw Error('Expected a secure WATCH_RELAY_URL origin');
    const key=signingKey(secret);
    const offers=new WeakMap();
    return function request(room,ws,target,publicKey) {
        const other=room.peers.get(target)?.ws;
        if (!other || other===ws || other.readyState!==1 || room.peers.get(ws.clientId)?.ws!==ws)
            return 'TARGET_UNAVAILABLE';
        const now=Date.now();
        let sent=offers.get(ws);
        if (!sent) offers.set(ws,sent=new WeakMap());
        if (now-(sent.get(other)?.time ?? 0)<1000) return 'RELAY_BUSY';
        sent.set(other,{generation:room.generation, publicKey,time:now});
        const received=offers.get(other)?.get(ws);
        if (!received?.publicKey || received.generation!==room.generation || now-received.time>20000) return;
        const pair=randomBytes(24).toString('base64url');
        const ticket=slot=>{
            const body=pair+'.'+slot+'.'+(now+20000);
            return body+'.'+sign(key,body);
        };
        const participants=[ws,other];
        const keys=[publicKey,received.publicKey];
        sent.set(other,{time:now});
        offers.get(other).set(ws,{time:now});
        for (const [side,client] of participants.entries()) {
            client.send(JSON.stringify({type:'RELAY_READY',roomId:room.roomId,peerId:participants[1-side].clientId,
                url,pair,side,own:keys[side],remote:keys[1-side],tickets:[ticket(2*side),ticket(2*side+1)]}));
        }
    };
}

module.exports={relayBroker,verifyTicket,signingKey};
