import {lengthAt} from './binary-transfer.js';

export function playerStream(store, schedule) {
    const pending = new Map();
    let meta, session, registration, cursor = 0;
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
            function finish(value) {
                clearTimeout(pending.get(port)?.timer);
                pending.delete(port);
                if (value !== undefined) port.postMessage(value);
                port.close();
            }
            if (!meta || message.session !== session || message.mediaId !== meta.mediaId)
                return finish({stale:true});
            if (index === null) return finish({size:meta.size, type:meta.type});
            if (!lengthAt(meta,index)) return finish({stale:true});
            if (message.playback) {
                cursor = index;
                if (!store.hasPayload(index) || index % 8 === 0) schedule();
            }
            if (store.hasPayload(index)) return finish(store.get(index));
            if (pending.size >= 64) return finish(null);
            port.onmessage = () => finish();
            pending.set(port, {index,finish,timer:setTimeout(() => finish(null),16000)});
            schedule();
        });
    }

    function clear() {
        meta = session = null;
        cursor = 0;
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
        return '/stream?' + new URLSearchParams({session,mediaId:meta.mediaId});
    }
    return {
        attach, clear,
        cursor:() => cursor,
        wanted:() => [...new Set([...pending.values()].map(item => item.index))].reverse(),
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

export async function checkMp4(file, signal) {
    if (!/\.mp4$/i.test(file.name)) throw Error('Unsupported format. Select an MP4 video.');
    const movie = await movieIndex(file, signal);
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
