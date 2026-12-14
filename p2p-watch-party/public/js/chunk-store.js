import {sha256} from './binary-transfer.js';
import {PieceCache} from './piece-cache.js';

// Four maximum 128-piece scheduling horizons. Binary downloads and hosts
// retain their separate in-memory and file-backed behavior respectively.
export const HOT_PIECES=512;
const MAX_WRITES=24;
export class ChunkStore {
    constructor() {
        this.chunks = new Map();
        this.owned = new Set();
        this.prefix = 0;
        this.cold=new Set();
        this.writing=new Set();
        this.reads=new Map();
        this.ahead=new Map();
    }

    configure({hashes,remove,wake,pinned=()=>false,limit=HOT_PIECES,cache=new PieceCache()}) {
        this.cache=cache;
        this.hashes=hashes;
        this.remove=remove;
        this.wake=wake;
        this.pinned=pinned;
        this.limit=limit;
    }

    get pressure() {
        return this.writing.size>=MAX_WRITES;
    }

    trim() {
        if (!this.cache) return;
        const cache=this.cache;
        if (this.chunks.size-this.writing.size<=this.limit || this.pressure) return;
        const entries=[];
        // Amortize transaction cost over at most one receiver window. Keep
        // young pieces and all uncommitted buffers readable during the write.
        const count=Math.min(12,this.limit,MAX_WRITES-this.writing.size);
        for (const [index,bytes] of this.chunks) {
            if (this.writing.has(index)) continue;
            if (this.limited) {
                if (this.pinned(index)) continue;
                this.delete(index);
                this.remove(index);
                if (this.chunks.size-this.writing.size<=this.limit) break;
            } else {
                entries.push([index,bytes]);
                this.writing.add(index);
                if (entries.length>=count) break;
            }
        }
        if (!entries.length) return;
        cache.writeBatch(entries).then(()=>{
            if (cache!==this.cache) return;
            for (const [index,bytes] of entries) {
                if (this.chunks.get(index)!==bytes) continue;
                this.cold.add(index);
                this.chunks.delete(index);
            }
        }).catch(error=>{
            if (cache!==this.cache) return;
            if (!this.limited) console.warn('Local media storage full or unavailable',error.name);
            this.storageError=error.name;
            this.limited=true;
        }).finally(()=>{
            if (cache!==this.cache) return;
            const blocked=this.pressure;
            for (const [index] of entries) this.writing.delete(index);
            this.trim();
            if (blocked && !this.pressure) this.wake();
        });
    }

    // A live caller holds a strong reference to the buffer even if it is
    // demoted during a send. Concurrent cold readers share a single job.
    async read(index) {
        if (this.chunks.has(index)) return this.get(index);
        if (!this.cold.has(index)) return;
        if (this.reads.has(index)) return this.reads.get(index);
        // 64 page ports, four uploads, one preflight and three local prefetches.
        if (this.reads.size>=72) return;
        const cache=this.cache;
        const job=cache.read(index).then(async bytes=>{
            if (cache!==this.cache) return;
            if (await sha256(bytes)!==this.hashes[index]) throw Error('Invalid cached piece');
            if (cache===this.cache && this.cold.has(index)) return bytes;
        }).catch(error=>{
            if (cache!==this.cache) return;
            console.warn('Discarding unreadable piece',index,error.name);
            this.delete(index);
            this.remove(index);
            this.wake();
        }).finally(()=>{if (cache===this.cache) this.reads.delete(index)});
        this.reads.set(index,job);
        return job;
    }

    // The worker pulls one piece at a time. Overlap only local reads for
    // the next three cold pieces, never issue speculative network requests.
    playback(index) {
        const job=this.ahead.get(index) ?? this.read(index);
        for (const i of this.ahead.keys())
            if (i<=index || i>index+3) this.ahead.delete(i);
        for (let i=index+1;i<=index+3 && this.reads.size<4;i++) {
            if (!this.cold.has(i)) break;
            if (!this.ahead.has(i)) this.ahead.set(i,this.read(i));
        }
        return job;
    }

    get size() {
        return this.owned.size;
    }

    clear() {
        this.cache?.close();
        this.cache=this.hashes=this.remove=this.wake=this.pinned=null;
        this.limited=false;
        this.storageError=null;
        this.ahead.clear();
        this.reads.clear();
        this.cold.clear();
        this.writing.clear();
        this.chunks.clear();
        this.owned.clear();
        this.prefix = 0;
    }

    has(index) {
        return this.owned.has(index);
    }

    hasPayload(index) {
        return this.chunks.has(index) || this.cold.has(index);
    }

    get(index) {
        return this.chunks.get(index);
    }

    add(index, arrayBuffer) {
        if (arrayBuffer !== undefined) {
            this.chunks.set(index, arrayBuffer);
            this.trim();
        }
        this.owned.add(index);
        while (this.owned.has(this.prefix)) this.prefix++;
    }

    addOwned(index) {
        this.owned.add(index);
        while (this.owned.has(this.prefix)) this.prefix++;
    }

    delete(index) {
        this.ahead.delete(index);
        this.cold.delete(index);
        this.prefix = Math.min(this.prefix,index);
        this.chunks.delete(index);
        return this.owned.delete(index);
    }

    indices() {
        return Array.from(this.owned);
    }

    [Symbol.iterator]() {
        return this.owned[Symbol.iterator]();
    }
}
