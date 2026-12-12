export class ChunkStore {
    constructor() {
        this.chunks = new Map();
        this.owned = new Set();
    }

    get size() {
        return this.owned.size;
    }

    clear() {
        this.chunks.clear();
        this.owned.clear();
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
    }

    addOwned(index) {
        this.owned.add(index);
    }

    delete(index) {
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
