const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RoomManager } = require('../server/room-manager');
const { createClockPong } = require('../server/clock-sync');
const { compactStateUpdates } = require('../server/state-compaction');
const { InMemoryDatabase } = require('../server/database');

class MockSocket {
    constructor() {
        this.clientId = null;
        this.readyState = 1;
        this.sent = [];
    }
    send(data) {
        this.sent.push(JSON.parse(data));
    }
}

test('RoomManager retains first host and isolates rooms', () => {
    const manager = new RoomManager();
    const host = new MockSocket();
    host.clientId = 'peer_host';
    const guest = new MockSocket();
    guest.clientId = 'peer_guest';
    const other = new MockSocket();
    other.clientId = 'peer_other';

    manager.admit(host, { type: 'CREATE_ROOM', roomId: ' Mixed ', displayName: 'Alice' });
    manager.admit(guest, { type: 'JOIN_ROOM', roomId: 'mixed', displayName: 'Bob', inviteToken: manager.rooms.get('mixed').inviteToken });
    manager.admit(other, { type: 'CREATE_ROOM', roomId: 'other', displayName: 'Carol' });

    assert.equal(manager.rooms.get('mixed').hostId, 'peer_host');
    assert.equal(manager.rooms.get('other').hostId, 'peer_other');
    assert.equal(manager.rooms.get('mixed').peers.size, 2);
    assert.equal(manager.rooms.get('other').peers.size, 1);
});

test('RoomManager promotes first remaining peer on host departure', () => {
    const manager = new RoomManager();
    const host = new MockSocket();
    host.clientId = 'peer_host';
    const guest = new MockSocket();
    guest.clientId = 'peer_guest';

    manager.admit(host, { type: 'CREATE_ROOM', roomId: 'movie', displayName: 'Alice' });
    manager.admit(guest, { type: 'JOIN_ROOM', roomId: 'movie', displayName: 'Bob', inviteToken: manager.rooms.get('movie').inviteToken });
    manager.removeClient(host);

    assert.equal(manager.rooms.get('movie').hostId, 'peer_guest');
    assert.equal(manager.rooms.get('movie').peers.get('peer_guest').role, 'host');
});

test('Clock pong retains existing protocol fields', () => {
    const pong = createClockPong(123.4, 5000, 5002);
    assert.deepEqual(pong, { type: 'NTP_PONG', t1: 123.4, t2: 5000, t3: 5002 });
});

test('State compaction preserves critical updates and coalesces redundant types', () => {
    const updates = [
        { type: 'SYNC_BEACON', hostTime: 1 },
        { type: 'HOST_CHANGED', newHostId: 'peer_b' },
        { type: 'SYNC_BEACON', hostTime: 2 },
        { type: 'PLAY_CONTROL', action: 'pause' }
    ];
    assert.deepEqual(compactStateUpdates(updates), [
        { type: 'HOST_CHANGED', newHostId: 'peer_b' },
        { type: 'PLAY_CONTROL', action: 'pause' },
        { type: 'SYNC_BEACON', hostTime: 2 }
    ]);
});

test('InMemoryDatabase preserves map get/set/delete behavior', () => {
    const database = new InMemoryDatabase();
    database.set('room', { roomId: 'alpha' });
    assert.deepEqual(database.get('room'), { roomId: 'alpha' });
    database.delete('room');
    assert.equal(database.get('room'), undefined);
});

async function importBrowserModule(relativePath) {
    const source = fs.readFileSync(path.join(__dirname, '..', relativePath), 'utf8');
    return import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
}

test('SyncController preserves deadband, rate, and hard-seek zones', async () => {
    const { SyncController } = await importBrowserModule('public/js/sync-controller.js');
    const controller = new SyncController({
        deadbandThresholdS: 0.030,
        hardSeekThresholdS: 1.000,
        maxRateDeviation: 0.08
    });

    assert.equal(controller.evaluate(0.020).playbackRate, 1.0);
    assert.equal(controller.evaluate(-0.500).playbackRate, 1.04);
    assert.equal(controller.evaluate(0.500).playbackRate, 0.96);
    assert.equal(controller.evaluate(-1.500).zone, 'large');
    assert.equal(controller.evaluate(-1.500).playbackRate, 1.08);
});

test('ChunkScheduler preserves urgent-first and rarest-first ranking', async () => {
    const { ChunkScheduler } = await importBrowserModule('public/js/chunk-scheduler.js');
    const scheduler = new ChunkScheduler();
    const rarity = new Map([[0, 2], [1, 1], [2, 3], [3, 1]]);
    const urgent = new Set([3]);

    const ranked = scheduler.rankMissingChunks([0, 1, 2, 3], urgent, rarity);
    assert.equal(ranked[0], 3);
    const background = ranked.slice(1);
    assert.ok(rarity.get(background[0]) <= rarity.get(background[1]));

    const owned = new Set([0]);
    const requests = new Set();
    assert.equal(scheduler.buildUrgentRange(0, 2, owned, requests), true);
    assert.deepEqual([...requests].sort((a, b) => a - b), [1, 2]);
});

test('TelemetryStore preserves entry cap and CSV columns', async () => {
    const { TelemetryStore } = await importBrowserModule('public/js/telemetry.js');
    const store = new TelemetryStore(2);
    store.add({ timestamp: 1, globalTime: 2, videoTime: '3', skewMs: 4, playbackRate: 1, syncStatus: 'ok', hardSeeks: 0, chunksOwned: 5, totalChunks: 6, peersCount: 2, rttMs: 7, offsetMs: 8 });
    store.add({ timestamp: 9, globalTime: 10, videoTime: '11', skewMs: 12, playbackRate: 1.02, syncStatus: 'stretch', hardSeeks: 0, chunksOwned: 13, totalChunks: 14, peersCount: 3, rttMs: 15, offsetMs: 16 });
    store.add({ timestamp: 17, globalTime: 18, videoTime: '19', skewMs: 20, playbackRate: 0.98, syncStatus: 'compress', hardSeeks: 1, chunksOwned: 21, totalChunks: 22, peersCount: 4, rttMs: 23, offsetMs: 24 });

    assert.equal(store.entries.length, 2);
    assert.equal(store.entries[0].timestamp, 9);
    const csv = store.toCsv();
    assert.match(csv, /^Timestamp,GlobalTime,VideoTimeSec/);
    assert.match(csv, /17,18,19,20/);
});

test('UI escaping preserves literals and formats bytes', async () => {
    const { escapeHtml, formatBytes } = await importBrowserModule('public/js/ui.js');
    assert.equal(escapeHtml('<b>&"'), '&lt;b&gt;&amp;&quot;');
    assert.equal(escapeHtml("Bob's"), 'Bob&#039;s');
    assert.equal(formatBytes(1024 * 1024), '1.00 MB');
});

test('Media projection and peer health preserve existing semantics', async () => {
    const media = await importBrowserModule('public/js/media-player.js');
    assert.equal(media.projectHostTime({ hostTime: 10, state: 'paused', playbackRate: 1, globalTimestamp: 0 }, 1000, 1), 10);
    assert.equal(media.canApplyMediaState(3, false), true);
    assert.equal(media.canApplyMediaState(2, false), false);

    const peer = await importBrowserModule('public/js/peer-manager.js');
    const record = peer.createPeerRecord('peer_b', 'guest', 'Bob');
    record.pc = { iceConnectionState: 'connected' };
    record.bulkChannel = { readyState: 'open' };
    assert.equal(peer.isPeerHealthy(record), true);
});
