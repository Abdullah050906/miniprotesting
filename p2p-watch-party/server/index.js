const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { RoomManager } = require('./room-manager');
const { createSignalingHandler } = require('./signaling');
const { InMemoryDatabase } = require('./database');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 65536 });
const roomManager = new RoomManager();
const database = new InMemoryDatabase();

app.use(express.static(path.join(__dirname, '..', 'public')));

wss.on('connection', createSignalingHandler(roomManager));

const heartbeatInterval = setInterval(() => {
    wss.clients.forEach(ws => {
        if (!ws.isAlive) {

            return ws.terminate();
        }
        ws.isAlive = false;
        ws.ping();
    });
}, 30000);

wss.on('close', () => {
    clearInterval(heartbeatInterval);
});

app.get('/api/status', (req, res) => {
    const roomSummaries = [];
    for (const [roomId, room] of roomManager.rooms.entries()) {
        roomSummaries.push({
            roomId,
            hostId: room.hostId,
            peerCount: room.peers.size,
            uptimeSec: Math.floor((Date.now() - room.createdAt) / 1000)
        });
    }
    res.json({
        status: 'online',
        totalRooms: roomManager.rooms.size,
        totalConnections: wss.clients.size,
        serverTime: Date.now(),
        rooms: roomSummaries
    });
});

const PORT = process.env.PORT || 3000;
if (require.main === module) {
    server.listen(PORT, () => {
        console.log(`[P2P Mesh Signaling & NTP Server] Running on http://localhost:${PORT}`);
    });
}

module.exports = {
    app,
    server,
    rooms: roomManager.rooms,
    wss,
    roomManager,
    database
};
