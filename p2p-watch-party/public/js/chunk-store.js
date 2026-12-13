export class ChunkStore {
    constructor() {
        this.chunks = new Map();
        this.owned = new Set();
        this.prefix = 0;
    }

    get size() {
        return this.owned.size;
    }

    clear() {
        this.chunks.clear();
        this.owned.clear();
        this.prefix = 0;
    }

    has(index) {
        return this.owned.has(index);
    }

    hasPayload(index) {
        return this.chunks.has(index);
    }

    get(index) {
        return this.chunks.get(index);
    }

    add(index, arrayBuffer) {
        if (arrayBuffer !== undefined) {
            this.chunks.set(index, arrayBuffer);
        }
        this.owned.add(index);
        while (this.owned.has(this.prefix)) this.prefix++;
    }

    addOwned(index) {
        this.owned.add(index);
        while (this.owned.has(this.prefix)) this.prefix++;
    }

    delete(index) {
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
