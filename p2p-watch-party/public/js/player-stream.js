import {CHUNK_SIZE,lengthAt} from './binary-transfer.js';

export function initializationGap(meta,store) {
    if (!store.hasPayload(0)) return 0;
    if (!meta.movie) return null; // Older senders omit the index hint.
    const {offset,size}=meta.movie;
    for (let i=Math.floor(offset/CHUNK_SIZE); i*CHUNK_SIZE<offset+size; i++)
        if (!store.hasPayload(i)) return i;
    return null;
}

// Check the actual worker route before handing it to the media element.
// Compare a bounded range against the already authenticated page buffer.
export async function probeStream(url,meta,store,signal) {
    const start=meta.movie?.offset ?? 0;
    const end=Math.min(meta.size-1,start+Math.min(16,meta.movie?.size??16)-1);
    const response=await fetch(url,{signal,headers:{Range:'bytes='+start+'-'+end}});
    const h=response.headers;
    const invalid=()=>Error('Invalid media response. Reload the secure page and retry.');
    if (response.status!==206 || h.get('content-range')!=='bytes '+start+'-'+end+'/'+meta.size ||
        h.get('content-length')!==String(end-start+1) || h.get('content-type')!=='video/mp4' ||
        h.get('accept-ranges')!=='bytes') {
        await response.body?.cancel();
        if (response.status===503) throw Error('Playback worker unavailable. Retry the connection.');
        throw invalid();
    }
    const bytes=new Uint8Array(await response.arrayBuffer());
    if (bytes.length!==end-start+1) throw invalid();
    let piece;
    for (let i=0;i<bytes.length;i++) {
        const pos=start+i;
        if (!piece || pos%CHUNK_SIZE===0) piece=new Uint8Array(await store.read(Math.floor(pos/CHUNK_SIZE)));
        if (bytes[i]!==piece[pos%CHUNK_SIZE])
            throw invalid();
    }
    if (meta.movie && String.fromCharCode(...bytes.slice(4,8))!=='moov')
        throw Error('Invalid MP4 movie index. Ask the host to reselect the file.');
}

export function playerStream(store, schedule) {
    const pending = new Map();
    let meta, session, registration, cursor = 0, failedRead=null;
    let readNumber=0, failedOrder=0, probe;
    const worker = window.isSecureContext && navigator.serviceWorker;
    function connect() {
        if (!worker) throw Error('Open the HTTPS invite or localhost to enable progressive playback.');
        registration ??= worker.register('/sw.js', {scope:'/', type:'module', updateViaCache:'none'})
            .catch(error => { registration = null; throw error; });
        return registration;
    }
    if (worker) {
        connect().catch(error => console.warn('Player worker unavailable', error));
        worker.addEventListener('message', event => {
            const message = event.data;
            const port = event.ports[0];
            if (message?.type !== 'STREAM_READ' || !port) return;
            const {index} = message;
            let finished=false;
            function finish(value) {
                if (finished) return;
                finished=true;
                clearTimeout(pending.get(port)?.timer);
                pending.delete(port);
                if (value !== undefined) port.postMessage(value);
                port.close();
            }
            if (!meta || message.session !== session || message.mediaId !== meta.mediaId)
                return finish({stale:true});
            if (index === null) return finish({size:meta.size, type:meta.type});
            if (!lengthAt(meta,index)) return finish({stale:true});
            const order=message.playback ? ++readNumber : 0;
            if (message.playback) {
                cursor = index;
                if (!store.hasPayload(index) || index % 8 === 0) schedule();
            }
            if (store.get(index)) return finish(store.get(index));
            if (pending.size >= 64) return finish(null);
            function expire(value) {
                if (!finished && order>failedOrder && session===message.session && !store.hasPayload(index)) {
                    failedOrder=order;
                    failedRead=index;
                    schedule();
                }
                finish(value);
            }
            port.onmessage = ({data}) => data==='timeout' ? expire() : finish();
            pending.set(port, {index,finish,order,timer:setTimeout(() => expire(null),16000)});
            if (store.hasPayload(index)) {
                const job=message.playback ? store.playback(index) : store.read(index);
                job.then(bytes=>{
                    if (finished || session!==message.session) return;
                    if (bytes) finish(bytes);
                    else schedule();
                });
            } else schedule();
        });
    }

    function clear() {
        probe?.abort();
        meta = session = null;
        cursor = readNumber = failedOrder = 0;
        failedRead=null;
        for (const {finish} of pending.values()) finish({stale:true});
    }

    async function attach(next) {
        clear();
        meta = next;
        if (!worker) throw Error('Open the HTTPS invite or localhost to enable progressive playback.');
        const id = session = crypto.randomUUID();
        let timer, onChange, disposed = false;
        try {
            await Promise.race([
                connect().then(() => new Promise(resolve => {
                    if (disposed) return resolve();
                    onChange = () => { if (worker.controller) resolve(); };
                    worker.addEventListener('controllerchange',onChange);
                    onChange();
                })),
                new Promise((_,reject) => {
                    timer = setTimeout(() => reject(Error('Player worker timed out. Reload over HTTPS.')),10000);
                })
            ]);
        } finally {
            clearTimeout(timer);
            disposed = true;
            if (onChange) worker.removeEventListener('controllerchange',onChange);
        }
        if (id !== session) return null;
        const url='/stream?' + new URLSearchParams({session,mediaId:meta.mediaId});
        probe=new AbortController();
        const active=probe;
        const timeout=setTimeout(()=>active.abort(),8000);
        try {
            await probeStream(url,meta,store,probe.signal);
            return id===session ? url : null;
        } catch (error) {
            if (id!==session) return null;
            if (error.name==='AbortError') throw Error('Playback worker timed out. Retry over HTTPS.');
            if (error instanceof TypeError) throw Error('Playback worker response interrupted. Retry over HTTPS.');
            throw error;
        } finally {
            clearTimeout(timeout);
        }
    }
    return {
        attach, clear,
        cursor:() => cursor,
        failed:()=>failedRead,
        awaiting:()=>[...pending.values()].some(item=>item.order>0),
        presented() {
            if (failedRead!==null && store.hasPayload(failedRead)) failedRead=null;
        },
        wanted:() => {
            const reads=[...pending.values()].filter(item=>!store.hasPayload(item.index)).sort((a,b)=>b.order-a.order).map(item=>item.index);
            if (failedRead!==null && !store.hasPayload(failedRead)) reads.unshift(failedRead);
            return [...new Set(reads)];
        },
        available(index) {
            for (const waiter of pending.values())
                if (waiter.index === index) waiter.finish(store.get(index));
        }
    };
}

// Skip the media payload by its declared box length. A normal MP4 may put
// its movie index after many megabytes of video. Never scan payload for codec tags.
export async function movieIndex(file, signal) {
    const invalid = () => Error('Unsupported format. The MP4 is incomplete or missing its movie index.');
    let movie, payload = false;
    for (let offset = 0, boxes = 0; offset < file.size; boxes++) {
        signal.throwIfAborted();
        if (boxes >= 4096 || file.size - offset < 8) throw invalid();
        const view = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
        let size = view.getUint32(0);
        const kind = String.fromCharCode(...new Uint8Array(view.buffer, 4, 4));
        if (size === 1) {
            if (view.byteLength < 16) throw invalid();
            size = Number(view.getBigUint64(8));
            if (size < 16) throw invalid();
        } else if (size === 0) size = file.size - offset;
        if (!Number.isSafeInteger(size) || size < 8 || size > file.size - offset) throw invalid();
        if (kind === 'moof') throw Error('Unsupported format. Export a non-fragmented MP4.');
        if (kind === 'moov') movie = {offset, size};
        if (kind === 'mdat') payload = true;
        offset += size;
    }
    if (!movie || !payload) throw invalid();
    return movie;
}

export async function checkMp4(file, signal, index) {
    if (!/\.mp4$/i.test(file.name)) throw Error('Unsupported format. Select an MP4 video.');
    const movie = index ?? await movieIndex(file, signal);
    const probe = document.createElement('video');
    const unsupported = () => Error('Unsupported format. This browser could not decode the video. Try H.264 MP4 with optional AAC audio.');
    if (!probe.canPlayType('video/mp4')) throw unsupported();
    signal.throwIfAborted();
    const url = URL.createObjectURL(file.slice(0, file.size, 'video/mp4'));
    let timer;
    const cancel = () => probe.onerror?.();
    try {
        await new Promise((resolve,reject) => {
            probe.onerror = () => reject(unsupported());
            probe.onloadeddata = () => probe.videoWidth && Number.isFinite(probe.duration) &&
                probe.duration > 0 ? resolve() : reject(unsupported());
            signal.addEventListener('abort',cancel,{once:true});
            timer = setTimeout(() => reject(Error('Video check timed out. Try opening the local file again.')),15000);
            probe.preload = 'auto';
            probe.src = url;
        });
    } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort',cancel);
        probe.onerror = probe.onloadeddata = null;
        probe.removeAttribute('src');
        probe.load();
        URL.revokeObjectURL(url);
    }
    return movie;
}
