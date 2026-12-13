import {byteRange} from './js/byte-range.js';
import {CHUNK_SIZE, MAX_SIZE} from './js/binary-transfer.js';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

function ask(client, identity, index, signal, timeout = 4000) {
    return new Promise((resolve, reject) => {
        const {port1, port2} = new MessageChannel();
        const timer = setTimeout(()=>cancel('timeout'), timeout);
        function finish(value, error) {
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            port1.close();
            if (error) reject(error);
            else resolve(value);
        }
        function cancel(reason) {
            port1.postMessage(reason==='timeout' && identity.playback ? 'timeout' : 'cancel');
            finish(null, new Error('Read cancelled or timed out'));
        }
        if (signal.aborted) return cancel();
        signal.addEventListener('abort', cancel, {once:true});
        port1.onmessage = event => finish(event.data);
        try {
            client.postMessage({type:'STREAM_READ', ...identity, index}, [port2]);
        } catch (error) {
            finish(null, error);
        }
    });
}

const failure = (status, headers = {}) => new Response(null, {status, headers:{
    'Cache-Control':'no-store','Content-Length':'0',...headers
}});

async function stream(event, url) {
    const {request} = event;
    if (!['GET','HEAD'].includes(request.method)) return failure(405, {Allow:'GET, HEAD'});
    const identity = {session:url.searchParams.get('session'), mediaId:url.searchParams.get('mediaId'), playback:request.destination === 'video'};
    if (!identity.session || !identity.mediaId) return failure(404);
    const client = event.clientId && await self.clients.get(event.clientId);
    if (!client) return failure(503);
    const abort = new AbortController();
    const stop = () => abort.abort();
    request.signal.addEventListener('abort', stop, {once:true});
    if (request.signal.aborted) stop();
    function cleanup() {
        request.signal.removeEventListener('abort', stop);
        stop();
    }
    let streaming = false;
    try {
        const meta = await ask(client, identity, null, abort.signal);
        if (meta?.stale) return failure(410);
        if (meta?.type !== 'video/mp4' || !Number.isSafeInteger(meta.size) ||
            meta.size < 1 || meta.size > MAX_SIZE) return failure(503);
        const range = byteRange(request.headers.get('Range'), meta.size);
        if (!range) return failure(416, {'Content-Range':'bytes */'+meta.size,'Accept-Ranges':'bytes'});
        const {start,end,status} = range;
        const headers = {'Content-Type':meta.type,'Accept-Ranges':'bytes','Cache-Control':'no-store',
            'Content-Length':String(end-start+1)};
        if (status === 206) headers['Content-Range'] = 'bytes '+start+'-'+end+'/'+meta.size;
        if (request.method === 'HEAD') return new Response(null,{status,headers});
        let cursor = start;
        async function read() {
            const index = Math.floor(cursor / CHUNK_SIZE);
            // Chrome may not forward aborts before response headers. Bound that wait
            // independently and explicitly cancel the owning page's priority request.
            const timeout = request.destination === 'video' ? 15000 : 4000;
            const result = await ask(client, identity, index, abort.signal, timeout);
            if (result?.stale) return null;
            const expected = Math.min(CHUNK_SIZE, meta.size - index*CHUNK_SIZE);
            if (!(result instanceof ArrayBuffer) || result.byteLength !== expected)
                throw Error('Verified piece unavailable');
            const offset = cursor % CHUNK_SIZE;
            return new Uint8Array(result,offset,Math.min(expected-offset,end-cursor+1));
        }
        // Resolve the first piece before committing headers. Later failures must error
        // the body rather than silently returning a shorter successful range.
        let first = await read();
        if (!first) return failure(410);
        const body = new ReadableStream({
            async pull(controller) {
                try {
                    const bytes = first || await read();
                    first = null;
                    if (!bytes || abort.signal.aborted) throw Error('Stream expired');
                    controller.enqueue(bytes);
                    cursor += bytes.byteLength;
                    if (cursor > end) {
                        controller.close();
                        cleanup();
                    }
                } catch (error) {
                    controller.error(error);
                    cleanup();
                }
            },
            cancel:cleanup
        });
        streaming = true;
        return new Response(body, {status,headers});
    } catch {
        return failure(503, {'Retry-After':'1'});
    } finally {
        if (!streaming) cleanup();
    }
}

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (url.origin === self.location.origin && url.pathname === '/stream')
        event.respondWith(stream(event,url));
});
