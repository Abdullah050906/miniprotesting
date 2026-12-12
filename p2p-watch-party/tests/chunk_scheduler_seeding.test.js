const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

function moduleDataUrl(relativePath) {
    const source = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
    return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

// BitTorrent-Style Chunk Scheduler implementation for testing
class SwarmScheduler {
    constructor(totalChunks) {
        this.totalChunks = totalChunks;
        this.myChunks = new Set();
        this.urgentChunks = new Set();
        this.peers = new Map(); // peerId -> { hasChunks: Set<number>, inflight: Set<number> }
        this.maxInflightPerPeer = 4;
    }

    addPeer(peerId, hasChunks = []) {
        this.peers.set(peerId, {
            hasChunks: new Set(hasChunks),
            inflight: new Set()
        });
    }

    setUrgentRange(start, end) {
        for (let i = start; i <= end; i++) {
            if (!this.myChunks.has(i) && i < this.totalChunks) {
                this.urgentChunks.add(i);
            }
        }
    }

    scheduleNextRequests() {
        const assignments = []; // { peerId, chunkIndex }
        const missing = [];
        const rarity = new Map();

        for (let i = 0; i < this.totalChunks; i++) {
            if (!this.myChunks.has(i)) {
                let count = 0;
                for (const [, p] of this.peers) {
                    if (p.hasChunks.has(i)) count++;
                }
                if (count > 0) {
                    missing.push(i);
                    rarity.set(i, count);
                }
            }
        }

        // Sort: Urgent first, then Rarest-First (lowest peer count)
        missing.sort((a, b) => {
            const aU = this.urgentChunks.has(a);
            const bU = this.urgentChunks.has(b);
            if (aU && !bU) return -1;
            if (!aU && bU) return 1;
            return (rarity.get(a) || 999) - (rarity.get(b) || 999);
        });

        for (const [peerId, peer] of this.peers) {
            while (peer.inflight.size < this.maxInflightPerPeer) {
                let target = -1;
                for (const chunkIdx of missing) {
                    // Check if already inflight anywhere
                    let alreadyInflight = false;
                    for (const [, p] of this.peers) {
                        if (p.inflight.has(chunkIdx)) {
                            alreadyInflight = true;
                            break;
                        }
                    }
                    if (!alreadyInflight && peer.hasChunks.has(chunkIdx)) {
                        target = chunkIdx;
                        break;
                    }
                }
                if (target === -1) break;
                peer.inflight.add(target);
                assignments.push({ peerId, chunkIndex: target });
            }
        }

        return assignments;
    }

    receiveChunk(chunkIndex) {
        this.myChunks.add(chunkIndex);
        this.urgentChunks.delete(chunkIndex);
        for (const [, p] of this.peers) {
            p.inflight.delete(chunkIndex);
        }
    }
}

test('BitTorrent-Style Swarm Scheduler & Seeding Tests', async (t) => {
    const integrity = await import(moduleDataUrl('public/js/chunk-integrity.js'));
    const storeModule = await import(moduleDataUrl('public/js/chunk-store.js'));
    const computeAdler32 = integrity.computeAdler32;
    const ChunkStore = storeModule.ChunkStore;

    await t.test('Adler32 Checksum verification detects corrupt chunks', () => {
        const cleanChunk = Buffer.from('Video frame payload binary data 64KB simulation');
        const checksum = computeAdler32(cleanChunk);
        assert.ok(checksum > 0);

        // Identical chunk passes
        assert.strictEqual(computeAdler32(cleanChunk), checksum);

        // Corrupted chunk fails
        const corruptedChunk = Buffer.from(cleanChunk);
        corruptedChunk[5] ^= 0xFF; // Flip bit
        assert.notStrictEqual(computeAdler32(corruptedChunk), checksum);
    });

    await t.test('ChunkStore preserves payload and ownership independently', () => {
        const store = new ChunkStore();
        assert.strictEqual(store.size, 0);

        store.addOwned(3);
        assert.strictEqual(store.has(3), true);
        assert.strictEqual(store.size, 1);
        assert.strictEqual(store.get(3), undefined);

        const payload = new Uint8Array([1, 2, 3]).buffer;
        store.add(3, payload);
        assert.strictEqual(store.hasPayload(3), true);
        assert.strictEqual(store.get(3), payload);
        assert.deepStrictEqual(store.indices(), [3]);

        store.add(3, payload);
        assert.strictEqual(store.size, 1);

        store.delete(3);
        assert.strictEqual(store.has(3), false);
        assert.strictEqual(store.hasPayload(3), false);
    });

    await t.test('Scheduler prioritizes urgent playback range before background chunks', () => {
        const scheduler = new SwarmScheduler(20);
        // Peer 1 has all chunks 0..19
        scheduler.addPeer('peer_host', Array.from({ length: 20 }, (_, i) => i));

        // Video playback requests range [10..13]
        scheduler.setUrgentRange(10, 13);

        const requests = scheduler.scheduleNextRequests();
        const requestedIndices = requests.map(r => r.chunkIndex);

        // The first 4 scheduled chunks MUST be the urgent ones: 10, 11, 12, 13
        assert.deepStrictEqual(requestedIndices.slice(0, 4), [10, 11, 12, 13]);
    });

    await t.test('Scheduler prioritizes rarest chunk across peers in background', () => {
        const scheduler = new SwarmScheduler(10);
        // Chunk 7 is only held by peer_A (rarest).
        // Chunks 0..5 are held by both peer_A and peer_B.
        scheduler.addPeer('peer_A', [0, 1, 2, 7]);
        scheduler.addPeer('peer_B', [0, 1, 2, 3, 4]);

        const requests = scheduler.scheduleNextRequests();
        const chunk7Req = requests.find(r => r.chunkIndex === 7);

        assert.ok(chunk7Req, 'Rarest chunk (7) must be scheduled');
        assert.strictEqual(chunk7Req.peerId, 'peer_A');
    });

    await t.test('Multi-Guest Seeding: Guest B downloads directly from Guest A without Host involvement', () => {
        const TOTAL_CHUNKS = 10;
        const hostChunks = new Map();
        for (let i = 0; i < TOTAL_CHUNKS; i++) {
            hostChunks.set(i, Buffer.from(`Payload-Chunk-${i}`));
        }

        // Guest A downloads chunks 0..4 from Host
        const guestAChunks = new Map();
        for (let i = 0; i < 5; i++) {
            guestAChunks.set(i, hostChunks.get(i));
        }

        // Now Host goes offline or is busy.
        // Guest B connects to Guest A and needs chunks 0..4
        const guestBScheduler = new SwarmScheduler(TOTAL_CHUNKS);
        guestBScheduler.addPeer('guest_A', [0, 1, 2, 3, 4]); // Guest A seeds chunks 0..4

        const reqs = guestBScheduler.scheduleNextRequests();
        assert.strictEqual(reqs.length, 4); // Max 4 inflight
        assert.ok(reqs.every(r => r.peerId === 'guest_A'));

        // Guest A fulfills the requests
        for (const req of reqs) {
            const data = guestAChunks.get(req.chunkIndex);
            assert.ok(data);
            guestBScheduler.receiveChunk(req.chunkIndex);
        }

        assert.strictEqual(guestBScheduler.myChunks.size, 4);
        assert.strictEqual(guestBScheduler.myChunks.has(0), true);
        assert.strictEqual(guestBScheduler.myChunks.has(3), true);
    });
});
