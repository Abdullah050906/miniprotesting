// Reliable bulk-stream v1. Hash pages come exclusively from the room host.
export const CHUNK_SIZE = 65536;
export const MAX_SIZE = 1024 ** 3;
export const PAGE = 128;
export const HEADER = 48;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function validMetadata(m) {
    return !!m && typeof m.mediaId === 'string' && uuid.test(m.mediaId) &&
        typeof m.name === 'string' && m.name.length > 0 && m.name.length <= 255 &&
        !/[\x00-\x1f]/.test(m.name) &&
        ['video/mp4', 'video/webm', 'application/octet-stream'].includes(m.type) &&
        Number.isSafeInteger(m.size) && m.size > 0 && m.size <= MAX_SIZE &&
        (m.movie === undefined || (m.type === 'video/mp4' && m.movie !== null &&
            Number.isSafeInteger(m.movie.offset) && m.movie.offset >= 0 &&
            Number.isSafeInteger(m.movie.size) && m.movie.size >= 8 &&
            m.movie.offset <= m.size - m.movie.size)) &&
        m.chunkSize === CHUNK_SIZE && m.totalChunks === Math.ceil(m.size / CHUNK_SIZE);
}

export function lengthAt(m, index) {
    if (!m || !Number.isInteger(index) || index < 0 || index >= m.totalChunks) return 0;
    return Math.min(CHUNK_SIZE, m.size - index * CHUNK_SIZE);
}

export async function sha256(buffer) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

export async function prepareFile(file, signal, movie) {
    const meta = {
        mediaId: crypto.randomUUID(), name: file.name, size: file.size,
        type: file.type || (/\.mp4$/i.test(file.name) ? 'video/mp4' :
            /\.webm$/i.test(file.name) ? 'video/webm' : 'application/octet-stream'),
        chunkSize: CHUNK_SIZE, totalChunks: Math.ceil(file.size / CHUNK_SIZE)
    };
    if (!validMetadata(meta)) throw Error('Select a nonempty MP4, WebM or binary file up to 1 GiB.');
    // Two bounded read lanes overlap disk I/O and WebCrypto without exposing
    // an incomplete manifest. Views avoid an extra copy of each piece.
    const hashes=new Array(meta.totalChunks);
    // One file read per manifest page. Limit simultaneous digests to the
    // previous 32 per lane regardless of the page size.
    const batch=PAGE;
    const blocks=new Set([0]);
    if (movie) {
        const span=batch*CHUNK_SIZE;
        for (let i=Math.floor(movie.offset/span);i*span<movie.offset+movie.size;i++)
            blocks.add(i*batch);
    }
    for (let i=0;i<meta.totalChunks;i+=batch) blocks.add(i);
    const order=blocks.values();
    async function lane() {
        for (let item=order.next();!item.done;item=order.next()) {
            signal?.throwIfAborted();
            const start=item.value;
            const end=Math.min(start+batch,meta.totalChunks);
            const stop=Math.min(end*CHUNK_SIZE,meta.size);
            const block=await file.slice(start*CHUNK_SIZE,stop).arrayBuffer();
            if (block.byteLength!==stop-start*CHUNK_SIZE) throw Error('File changed while hashing');
            signal?.throwIfAborted();
            for (let base=start;base<end;base+=32) {
                signal?.throwIfAborted();
                await Promise.all(Array.from({length:Math.min(32,end-base)},async(_,i)=>{
                    const index=base+i;
                    hashes[index]=await sha256(new Uint8Array(block,(index-start)*CHUNK_SIZE,lengthAt(meta,index)));
                }));
            }
        }
    }
    await Promise.all([lane(),lane()]);
    signal?.throwIfAborted();
    return {meta, hashes};
}

// One host file per cache. Sequential reads and neighboring requests from
// different guests share a bounded read, including while it is in progress.
export class HostReader {
    constructor(file) {
        this.file=file;
        this.blocks=new Map();
    }

    async read(index) {
        const blockSize=8*CHUNK_SIZE;
        const start=index*CHUNK_SIZE;
        const base=Math.floor(start/blockSize)*blockSize;
        const length=Math.min(this.file.size-start,CHUNK_SIZE);
        if (!Number.isSafeInteger(index) || index<0 || length<=0) throw RangeError('Invalid piece');
        let job=this.blocks.get(base);
        if (!job) {
            job=this.file.slice(base,base+blockSize).arrayBuffer();
            if (this.blocks.size>=8) this.blocks.delete(this.blocks.keys().next().value);
            this.blocks.set(base,job);
        }
        try {
            return new Uint8Array(await job,start-base,length);
        } catch (error) {
            if (this.blocks.get(base)===job) this.blocks.delete(base);
            throw error;
        }
    }
}

// Self-identifying segments avoid pairing an unrelated binary message with a text header.
export function frames({mediaId, requestId, index}, buffer, limit) {
    const payload=buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const result = [];
    const identity=encoder.encode(mediaId);
    if (limit <= HEADER) throw RangeError('SCTP message limit too small');
    for (let offset = 0; offset < buffer.byteLength; offset += limit - HEADER) {
        const length = Math.min(limit - HEADER, buffer.byteLength - offset);
        const data = new Uint8Array(HEADER + length);
        data.set(identity);
        const view = new DataView(data.buffer);
        view.setUint32(36, requestId);
        view.setUint32(40, index);
        view.setUint32(44, offset);
        data.set(payload.subarray(offset,offset+length), HEADER);
        result.push(data.buffer);
    }
    return result;
}

export async function receiveFrame(meta, hashes, pending, data) {
    if (!meta || !(data instanceof ArrayBuffer) || data.byteLength <= HEADER ||
        data.byteLength > HEADER + CHUNK_SIZE) return;
    const view = new DataView(data);
    const index = view.getUint32(40);
    const req = pending.get(index);
    const length = lengthAt(meta, index);
    if (!req || !length || req.verifying || req.requestId !== view.getUint32(36) ||
        decoder.decode(new Uint8Array(data, 0, 36)) !== meta.mediaId ||
        view.getUint32(44) !== req.offset || !hashes[index]) return;
    const bytes = new Uint8Array(data, HEADER);
    if (req.offset + bytes.length > length) return;
    req.bytes ??= new Uint8Array(length);
    req.bytes.set(bytes, req.offset);
    req.offset += bytes.length;
    req.progressAt=performance.now();
    req.firstAt??=req.progressAt;
    // A segment proves progress on this exact request, even on a slow link.
    if (req.deadline) req.deadline = Math.max(req.deadline,performance.now()+3000);
    if (req.offset !== length) return;
    req.verifying = true;
    req.verifyAt=performance.now();
    const valid = await sha256(req.bytes) === hashes[index];
    if (pending.get(index) !== req) return;
    return {index, buffer: valid ? req.bytes.buffer : null};
}

// Preserve page boundaries and immutable digest order while publishing
// initialization and estimated current-playback hashes first.
export function hashOrder(meta,position,duration) {
    const pages=new Set([0]);
    if (meta.movie) {
        const span=PAGE*CHUNK_SIZE;
        for (let i=Math.floor(meta.movie.offset/span);i*span<meta.movie.offset+meta.movie.size;i++)
            pages.add(i*PAGE);
    }
    if (position>0 && position<duration && Number.isFinite(duration))
        pages.add(PAGE*Math.floor(meta.totalChunks*position/duration/PAGE));
    for (let i=0;i<meta.totalChunks;i+=PAGE) pages.add(i);
    return [...pages];
}

export class BulkQueue {
    constructor(channel, limit, onFailure) {
        this.channel = channel;
        this.limit = Math.min(limit || Infinity, CHUNK_SIZE + HEADER);
        this.onFailure = onFailure;
        this.items = [];
        this.bytes = 0;
        channel.bufferedAmountLowThreshold = 256 * 1024;
        channel.onbufferedamountlow = () => this.drain();
    }

    send(message) {
        return this.enqueue([JSON.stringify(message)]);
    }

    enqueue(parts, done) {
        if (this.closed || this.channel.readyState !== 'open') return false;
        const items = parts.map(data => ({data, size: typeof data === 'string'
            ? encoder.encode(data).length : data.byteLength}));
        const size = items.reduce((sum, item) => sum + item.size, 0);
        if (this.bytes + size > 2 * 1024 ** 2 || this.items.length + items.length > 1024 ||
            items.some(item => item.size > this.limit)) return false;
        items.at(-1).done = done;
        this.items.push(...items);
        this.bytes += size;
        this.drain();
        return !this.closed;
    }

    drain() {
        while (this.items.length && this.channel.readyState === 'open') {
            const item = this.items[0];
            if (this.channel.bufferedAmount + item.size > 1024 ** 2) return;
            try {
                this.channel.send(item.data);
            } catch (error) {
                if (error.name === 'OperationError' && (item.retries = (item.retries || 0) + 1) <= 5) {
                    clearTimeout(this.timer);
                    this.timer = setTimeout(() => this.drain(), 100);
                    return;
                }
                this.close();
                this.onFailure(error);
                return;
            }
            this.items.shift();
            this.bytes -= item.size;
            item.done?.();
        }
    }

    close() {
        this.closed = true;
        clearTimeout(this.timer);
        this.channel.onbufferedamountlow = null;
        this.items.length = this.bytes = 0;
    }
}
