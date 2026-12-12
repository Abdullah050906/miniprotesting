const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');

// In-Memory Mock WebSocket pair for fast, isolated, sandbox-compliant testing
class MockWebSocket extends EventEmitter {
    constructor(role = 'client') {
        super();
        this.role = role;
        this.readyState = 1; // OPEN
        this.messages = [];
        this.peer = null;
    }

    static createPair() {
        const client = new MockWebSocket('client');
        const server = new MockWebSocket('server');
        client.peer = server;
        server.peer = client;
        return { client, server };
    }

    send(data) {
        if (this.peer && this.peer.readyState === 1) {
            const parsed = JSON.parse(data);
            if (this.role === 'server') {
                this.peer.messages.push(parsed);
            }
            // Deliver asynchronously
            setImmediate(() => {
                this.peer.emit('message', data);
            });
        }
    }

    close() {
        this.readyState = 3; // CLOSED
        if (this.peer && this.peer.readyState !== 3) {
            this.peer.readyState = 3;
            setImmediate(() => {
                this.emit('close');
                this.peer.emit('close');
            });
        }
    }
}

// In-Memory Signaling Hub implementing the exact server.js room logic
class MockSignalingServer {
    constructor() {
        this.rooms = new Map();
        this.clientToRoom = new Map();
    }

    getOrCreateRoom(roomId) {
        if (!this.rooms.has(roomId)) {
            this.rooms.set(roomId, { roomId, hostId: null, peers: new Map() });
        }
        return this.rooms.get(roomId);
    }

    broadcastToRoom(roomId, messageObj, excludeClientId = null) {
        const room = this.rooms.get(roomId);
        if (!room) return;
        const msgString = JSON.stringify(messageObj);
        for (const [peerId, peer] of room.peers.entries()) {
            if (peerId !== excludeClientId && peer.ws.readyState === 1) {
                peer.ws.send(msgString);
            }
        }
    }

    broadcastRoomPeerList(roomId) {
        const room = this.rooms.get(roomId);
        if (!room) return;
        const peerList = Array.from(room.peers.values()).map(p => ({
            id: p.clientId,
            role: p.role,
            isHost: p.clientId === room.hostId
        }));
        this.broadcastToRoom(roomId, {
            type: 'ROOM_PEERS',
            roomId,
            hostId: room.hostId,
            peers: peerList
        });
    }

    removeClientFromRoom(ws) {
        const clientId = ws.clientId;
        if (!clientId) return;
        const roomId = this.clientToRoom.get(clientId);
        if (!roomId) return;
        this.clientToRoom.delete(clientId);
        const room = this.rooms.get(roomId);
        if (!room) return;

        room.peers.delete(clientId);
        if (room.hostId === clientId) {
            if (room.peers.size > 0) {
                const nextPeer = room.peers.values().next().value;
                room.hostId = nextPeer.clientId;
                nextPeer.role = 'host';
                this.broadcastToRoom(roomId, { type: 'HOST_CHANGED', newHostId: room.hostId });
            } else {
                room.hostId = null;
            }
        }
        if (room.peers.size === 0) {
            this.rooms.delete(roomId);
        } else {
            this.broadcastRoomPeerList(roomId);
        }
    }

    handleConnection(ws) {
        const clientId = 'peer_' + Math.random().toString(36).substring(2, 8);
        ws.clientId = clientId;

        ws.send(JSON.stringify({ type: 'WELCOME', clientId, serverTime: Date.now() }));

        ws.on('message', (message) => {
            let data;
            try { data = JSON.parse(message); } catch (e) { return; }

            if (data.type === 'NTP_PING') {
                ws.send(JSON.stringify({ type: 'NTP_PONG', t1: data.t1, t2: Date.now() }));
                return;
            }

            if (data.type === 'JOIN_ROOM') {
                const roomId = data.roomId;
                const room = this.getOrCreateRoom(roomId);
                if (data.role === 'host' || !room.hostId) {
                    room.hostId = clientId;
                }
                const peerRecord = {
                    ws,
                    clientId,
                    role: (room.hostId === clientId) ? 'host' : 'guest'
                };
                room.peers.set(clientId, peerRecord);
                this.clientToRoom.set(clientId, roomId);

                ws.send(JSON.stringify({
                    type: 'JOINED_ROOM',
                    roomId,
                    clientId,
                    role: peerRecord.role,
                    isHost: (room.hostId === clientId)
                }));
                this.broadcastRoomPeerList(roomId);
                return;
            }

            if (data.target && data.payload) {
                const roomId = this.clientToRoom.get(clientId);
                if (!roomId) return;
                const room = this.rooms.get(roomId);
                if (!room) return;
                const target = room.peers.get(data.target);
                if (target && target.ws.readyState === 1) {
                    target.ws.send(JSON.stringify({ from: clientId, payload: data.payload }));
                }
            }
        });

        ws.on('close', () => this.removeClientFromRoom(ws));
    }
}

function waitForMessage(clientWs, type, timeoutMs = 1500) {
    return new Promise((resolve, reject) => {
        const start = Date.now();
        const check = () => {
            const found = clientWs.messages.find(m => m.type === type);
            if (found) return resolve(found);
            if (Date.now() - start > timeoutMs) return reject(new Error(`Timeout waiting for message ${type}`));
            setTimeout(check, 10);
        };
        check();
    });
}

test('Signaling & Room Partitioning Test Suite', async (t) => {
    const server = new MockSignalingServer();

    function connectMockClient() {
        const { client, server: serverWs } = MockWebSocket.createPair();
        server.handleConnection(serverWs);
        return client;
    }

    await t.test('Client connects, receives WELCOME, and performs NTP sync', async () => {
        const client = connectMockClient();
        const welcome = await waitForMessage(client, 'WELCOME');
        assert.ok(welcome.clientId.startsWith('peer_'));
        assert.ok(typeof welcome.serverTime === 'number');

        // Test NTP ping
        const t1 = 54321.09;
        client.send(JSON.stringify({ type: 'NTP_PING', t1 }));
        const pong = await waitForMessage(client, 'NTP_PONG');
        assert.strictEqual(pong.t1, t1);
        assert.ok(pong.t2 > 0);
        client.close();
    });

    await t.test('Room Isolation: Clients in different rooms do not receive each other signals', async () => {
        const c1 = connectMockClient();
        const c2 = connectMockClient();
        const c3 = connectMockClient();

        await waitForMessage(c1, 'WELCOME');
        await waitForMessage(c2, 'WELCOME');
        await waitForMessage(c3, 'WELCOME');

        c1.send(JSON.stringify({ type: 'JOIN_ROOM', roomId: 'movie-night', role: 'host' }));
        c2.send(JSON.stringify({ type: 'JOIN_ROOM', roomId: 'movie-night', role: 'guest' }));
        c3.send(JSON.stringify({ type: 'JOIN_ROOM', roomId: 'study-room', role: 'guest' }));

        const j1 = await waitForMessage(c1, 'JOINED_ROOM');
        const j2 = await waitForMessage(c2, 'JOINED_ROOM');
        const j3 = await waitForMessage(c3, 'JOINED_ROOM');

        assert.strictEqual(j1.roomId, 'movie-night');
        assert.strictEqual(j1.isHost, true);
        assert.strictEqual(j2.roomId, 'movie-night');
        assert.strictEqual(j2.isHost, false);
        assert.strictEqual(j3.roomId, 'study-room');

        // c1 signals c3 (in different room) -> MUST NOT reach c3
        c1.send(JSON.stringify({ target: j3.clientId, payload: { sensitive: 'token' } }));

        await new Promise(r => setTimeout(r, 100));
        const leak = c3.messages.find(m => m.payload && m.payload.sensitive === 'token');
        assert.strictEqual(leak, undefined, 'Room isolation failed: message leaked across rooms!');

        c1.close();
        c2.close();
        c3.close();
    });

    await t.test('Host migration on disconnect', async () => {
        const host = connectMockClient();
        const guest = connectMockClient();

        await waitForMessage(host, 'WELCOME');
        await waitForMessage(guest, 'WELCOME');

        host.send(JSON.stringify({ type: 'JOIN_ROOM', roomId: 'failover-test', role: 'host' }));
        guest.send(JSON.stringify({ type: 'JOIN_ROOM', roomId: 'failover-test', role: 'guest' }));

        await waitForMessage(host, 'JOINED_ROOM');
        const guestJoin = await waitForMessage(guest, 'JOINED_ROOM');

        // Disconnect host
        host.close();

        const promo = await waitForMessage(guest, 'HOST_CHANGED');
        assert.strictEqual(promo.newHostId, guestJoin.clientId);

        guest.close();
    });
});
