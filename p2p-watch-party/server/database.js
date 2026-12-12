// In-memory compatibility store for the existing server behavior.
// Replace this adapter with SQLite in a future persistence task.
class InMemoryDatabase {
    constructor() {
        this.records = new Map();
    }

    get(key) {
        return this.records.get(key);
    }

    set(key, value) {
        this.records.set(key, value);
    }

    delete(key) {
        this.records.delete(key);
    }
}

module.exports = { InMemoryDatabase };
