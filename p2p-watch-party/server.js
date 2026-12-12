const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Serve static files from public directory
app.use(express.static(path.join(__dirname, 'public')));

/**
 * Room and Peer State
 * rooms: Map<string, {
 *   roomId: string,
 *   hostId: string | null,
 *   createdAt: number,
 *   peers: Map<string, { ws: WebSocket, clientId: string, role: string, displayName: string, joinedAt: number }>
 * }>
 */
const rooms = new Map();
const clientToRoom = new Map(); // clientId -> roomId

function getOrCreateRoom(roomId) {
    if (!rooms.has(roomId)) {
        rooms.set(roomId, {
            roomId,
            hostId: null,
            createdAt: Date.now(),
            peers: new Map()
        });
    }
    return rooms.get(roomId);
}

function broadcastToRoom(roomId, messageObj, excludeClientId = null) {
    const room = rooms.get(roomId);
    if (!room) return;
    const msgString = JSON.stringify(messageObj);
    for (const [peerId, peer] of room.peers.entries()) {
        if (peerId !== excludeClientId && peer.ws.readyState === WebSocket.OPEN) {
            peer.ws.send(msgString);
        }
    }
}

function broadcastRoomPeerList(roomId) {
    const room = rooms.get(roomId);
    if (!room) return;
    const peerList = Array.from(room.peers.values()).map(p => ({
        id: p.clientId,
        role: p.role,
        displayName: p.displayName,
        isHost: p.clientId === room.hostId
    }));
    broadcastToRoom(roomId, {
        type: 'ROOM_PEERS',
        roomId,
        hostId: room.hostId,
        peers: peerList
    });
}

function removeClientFromRoom(ws) {
    const clientId = ws.clientId;
    if (!clientId) return;
    const roomId = clientToRoom.get(clientId);
    if (!roomId) return;

    clientToRoom.delete(clientId);
    const room = rooms.get(roomId);
    if (!room) return;

    room.peers.delete(clientId);

    // If leaving client was host, elect new host if peers remain
    if (room.hostId === clientId) {
        if (room.peers.size > 0) {
            const nextPeer = room.peers.values().next().value;
            room.hostId = nextPeer.clientId;
            nextPeer.role = 'host';
            broadcastToRoom(roomId, {
                type: 'HOST_CHANGED',
                newHostId: room.hostId
            });
        } else {
            room.hostId = null;
        }
    }

    if (room.peers.size === 0) {
        rooms.delete(roomId);
    } else {
        broadcastRoomPeerList(roomId);
        broadcastToRoom(roomId, {
            type: 'PEER_LEFT',
            peerId: clientId
        });
    }
}

wss.on('connection', (ws) => {
    const clientId = 'peer_' + Math.random().toString(36).substring(2, 9);
    ws.clientId = clientId;
    ws.isAlive = true;

    ws.on('pong', () => {
        ws.isAlive = true;
    });

    // Send welcome with clientId and server time
    ws.send(JSON.stringify({
        type: 'WELCOME',
        clientId,
        serverTime: Date.now()
    }));

    ws.on('message', (message) => {
        let data;
        try {
            data = JSON.parse(message);
        } catch (e) {
            return;
        }

        // 1. High-precision NTP ping-pong for global clock alignment
        if (data.type === 'NTP_PING') {
            ws.send(JSON.stringify({
                type: 'NTP_PONG',
                t1: data.t1,
                t2: Date.now()
            }));
            return;
        }

        // 2. Room Join
        if (data.type === 'JOIN_ROOM') {
            const roomId = (data.roomId || 'default-room').trim().toLowerCase();
            const requestedRole = data.role === 'host' ? 'host' : 'guest';
            const displayName = data.displayName || (requestedRole === 'host' ? 'Host' : 'Guest ' + clientId.slice(-4));

            // Remove from existing room if any
            removeClientFromRoom(ws);

            const room = getOrCreateRoom(roomId);
            if (!room.hostId) {
                room.hostId = clientId;
            }

            const peerRecord = {
                ws,
                clientId,
                role: (room.hostId === clientId) ? 'host' : 'guest',
                displayName,
                joinedAt: Date.now()
            };

            room.peers.set(clientId, peerRecord);
            clientToRoom.set(clientId, roomId);

            ws.send(JSON.stringify({
                type: 'JOINED_ROOM',
                roomId,
                clientId,
                role: peerRecord.role,
                isHost: (room.hostId === clientId),
                hostId: room.hostId
            }));

            broadcastRoomPeerList(roomId);
            return;
        }

        // 3. WebRTC Signaling Relaying within the same room
        if (data.target && data.payload) {
            const roomId = clientToRoom.get(clientId);
            if (!roomId) return;
            const room = rooms.get(roomId);
            if (!room) return;

            const targetPeer = room.peers.get(data.target);
            if (targetPeer && targetPeer.ws.readyState === WebSocket.OPEN) {
                targetPeer.ws.send(JSON.stringify({
                    type: 'SIGNAL',
                    from: clientId,
                    payload: data.payload
                }));
            }
            return;
        }

        // 4. Room Chat & State Announcements
        if (data.type === 'ROOM_CHAT') {
            const roomId = clientToRoom.get(clientId);
            if (!roomId) return;
            broadcastToRoom(roomId, {
                type: 'ROOM_CHAT',
                from: clientId,
                sender: data.sender || clientId,
                text: data.text,
                timestamp: Date.now()
            });
        }
    });

    ws.on('close', () => {
        removeClientFromRoom(ws);
    });

    ws.on('error', () => {
        removeClientFromRoom(ws);
    });
});

// WebSocket Heartbeat / Dead Connection Cleanup every 30 seconds
const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
        if (!ws.isAlive) {
            removeClientFromRoom(ws);
            return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

wss.on('close', () => {
    clearInterval(heartbeatInterval);
});

// Health check and diagnostic API
app.get('/api/status', (req, res) => {
    const roomSummaries = [];
    for (const [roomId, room] of rooms.entries()) {
        roomSummaries.push({
            roomId,
            hostId: room.hostId,
            peerCount: room.peers.size,
            uptimeSec: Math.floor((Date.now() - room.createdAt) / 1000)
        });
    }
    res.json({
        status: 'online',
        totalRooms: rooms.size,
        totalConnections: wss.clients.size,
        serverTime: Date.now(),
        rooms: roomSummaries
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`[P2P Mesh Signaling & NTP Server] Running on http://localhost:${PORT}`);
});

module.exports = { app, server, rooms, wss };
