/**
 * Progressive Video Stream Service Worker
 * Intercepts /stream requests and satisfies HTTP 206 Partial Content / 200 OK
 * from memory or notifies the P2P swarm scheduler to prioritize requested byte ranges.
 */

const fileChunks = new Map();
let totalChunksExpected = 0;
let totalFileSize = 0;
let mimeType = 'video/mp4';
const CHUNK_SIZE = 64 * 1024; // 64 KB

self.addEventListener('install', (e) => {
    self.skipWaiting();
});

self.addEventListener('activate', (e) => {
    e.waitUntil(self.clients.claim());
});

self.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg) return;

    if (msg.type === 'INIT') {
        fileChunks.clear();
        totalChunksExpected = msg.totalChunks;
        mimeType = msg.mimeType || 'video/mp4';
        totalFileSize = msg.totalSize || (totalChunksExpected * CHUNK_SIZE);
    } else if (msg.type === 'CHUNK') {
        fileChunks.set(msg.index, msg.chunk);
    } else if (msg.type === 'CLEAR') {
        fileChunks.clear();
        totalChunksExpected = 0;
        totalFileSize = 0;
    }
});

async function notifyClientsToPrioritize(startChunk, endChunk) {
    const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
    for (const client of clients) {
        client.postMessage({
            type: 'PRIORITIZE_RANGE',
            startChunk,
            endChunk
        });
    }
}

// The owning page retains verified pieces throughout playback, including worker restarts.
async function readPagePiece(client, index) {
    const { port1, port2 } = new MessageChannel();
    try {
        return await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Player page unavailable')), 15000);
            port1.onmessage = event => { clearTimeout(timeout); resolve(event.data); };
            client.postMessage({ type: 'READ_PIECE', index }, [port2]);
        });
    } finally {
        port1.close();
    }
}

async function servePageStream(event, url) {
    const client = await self.clients.get(event.clientId);
    if (!client) return new Response('Player page unavailable', { status: 503 });
    const size = Number(url.searchParams.get('size'));
    const range = event.request.headers.get('Range');
    let start = 0;
    let end = size - 1;
    if (range) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (!match || (!match[1] && !match[2])) return new Response(null, {status:416});
        if (match[1]) {
            start = Number(match[1]);
            if (match[2]) end = Math.min(end, Number(match[2]));
        } else start = Math.max(0, size - Number(match[2]));
    }
    if (!Number.isSafeInteger(size) || start > end || start >= size) {
        return new Response(null, { status:416, headers:{'Content-Range':'bytes */' + size} });
    }
    let cursor = start;
    let cancelled = false;
    const body = new ReadableStream({
        async pull(controller) {
            const index = Math.floor(cursor / CHUNK_SIZE);
            while (!cancelled) {
                const piece = await readPagePiece(client, index);
                if (cancelled) return;
                if (!piece) {
                    await new Promise(resolve => setTimeout(resolve, 40));
                    continue;
                }
                const offset = cursor % CHUNK_SIZE;
                const length = Math.min(piece.byteLength - offset, end - cursor + 1);
                if (length <= 0) throw new Error('Invalid media piece length');
                controller.enqueue(new Uint8Array(piece, offset, length));
                cursor += length;
                if (cursor > end) controller.close();
                return;
            }
        },
        cancel() { cancelled = true; }
    });
    const headers = {
        'Accept-Ranges':'bytes', 'Cache-Control':'no-store', 'Content-Length':String(end - start + 1),
        'Content-Type':url.searchParams.get('type') || 'video/mp4'
    };
    if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    return new Response(body, {status:range ? 206 : 200, headers});
}
self.addEventListener('fetch', (event) => {
    const url = new URL(event.request.url);
    if (url.pathname === '/stream') {
        if (url.searchParams.has('size')) {
            event.respondWith(servePageStream(event, url));
            return;
        }
        const rangeHeader = event.request.headers.get('range');

        event.respondWith(new Promise(async (resolve) => {
            // Wait up to 10 seconds for initial metadata if needed
            let waitAttempts = 0;
            while (totalFileSize === 0 && waitAttempts < 100) {
                await new Promise(r => setTimeout(r, 100));
                waitAttempts++;
            }

            if (totalFileSize === 0) {
                return resolve(new Response('Stream not initialized', { status: 503 }));
            }

            let start = 0;
            let end = totalFileSize - 1;

            if (rangeHeader) {
                const parts = rangeHeader.replace(/bytes=/, '').split('-');
                start = parseInt(parts[0], 10);
                if (parts[1]) {
                    end = parseInt(parts[1], 10);
                }
            }

            // Bound end
            if (end >= totalFileSize) {
                end = totalFileSize - 1;
            }

            const startChunk = Math.floor(start / CHUNK_SIZE);
            const endChunk = Math.floor(end / CHUNK_SIZE);

            // Signal main thread to schedule chunks in this range urgently
            notifyClientsToPrioritize(startChunk, Math.min(startChunk + 10, totalChunksExpected - 1));

            let currentByte = start;
            let cancelled = false;
            const stream = new ReadableStream({
                async pull(controller) {
                    const index = Math.floor(currentByte / CHUNK_SIZE);
                    while (!fileChunks.has(index) && !cancelled) {
                        await notifyClientsToPrioritize(index, index);
                        await new Promise(resolveWait => setTimeout(resolveWait, 200));
                    }
                    if (cancelled) return;
                    const chunk = fileChunks.get(index);
                    const offset = currentByte % CHUNK_SIZE;
                    const length = Math.min(chunk.byteLength - offset, end - currentByte + 1);
                    controller.enqueue(new Uint8Array(chunk, offset, length));
                    currentByte += length;
                    if (currentByte > end) controller.close();
                },
                cancel() { cancelled = true; }
            });
            const headers = {
                'Content-Type': mimeType,
                'Accept-Ranges': 'bytes',
                'Content-Range': `bytes ${start}-${end}/${totalFileSize}`,
                'Content-Length': String(end - start + 1),
                'Cache-Control': 'no-cache'
            };

            resolve(new Response(stream, {
                status: rangeHeader ? 206 : 200,
                headers: headers
            }));
        }));
    }
});
