const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { RoomManager } = require('./room-manager');
const { createSignalingHandler } = require('./signaling');
const { Repository } = require('./database');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, maxPayload: 65536 });
const database = new Repository(process.env.WATCH_DB || path.join(__dirname,'../data/rooms.sqlite'));
const roomManager = new RoomManager(database,process.env.WATCH_COMPACTION!=='off');
const flush = setInterval(()=>{
    try { roomManager.compactor.flush(); }
    catch (err) { console.error('Progress write failed',err); }
},20);
flush.unref();

app.use(express.static(path.join(__dirname, '..', 'public')));

const {relayBroker}=require('./relay-tickets');
let relay=relayBroker(process.env.WATCH_RELAY_URL,process.env.WATCH_RELAY_SECRET);
function configureRelay(url,secret) {
    relay=relayBroker(url,secret);
}
wss.on('connection', ws=>createSignalingHandler(roomManager,relay)(ws));

const maintenance=setInterval(()=>{
    try {
        database.maintain();
    } catch (err) { console.error('Database maintenance failed',err); }
},60000);
maintenance.unref();

const heartbeatInterval = setInterval(() => {
    wss.clients.forEach(ws => {
        if (!ws.isAlive) {

            return ws.terminate();
        }
        ws.isAlive = false;
        if (ws.readyState===1) ws.probe();
    });
}, 30000);

wss.on('close', () => {
    clearInterval(heartbeatInterval);
    clearInterval(flush);
    clearInterval(maintenance);
    for (const room of roomManager.rooms.values()) for (const r of room.resumes.values()) clearTimeout(r.timer);
    roomManager.compactor.flush(Infinity);
    database.close();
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

function shutdown() {
    if (!server.listening) return;
    server.close();
    for (const ws of wss.clients) ws.close(1001,'Server restarting');
    wss.close();
}

const PORT = process.env.PORT || 3000;
if (require.main === module) {
    process.once('SIGTERM',shutdown);
    process.once('SIGINT',shutdown);
    server.listen(PORT, () => {
        console.log(`[P2P Mesh Signaling & NTP Server] Running on http://localhost:${PORT}`);
    });
}

module.exports = {
    configureRelay,
    shutdown,
    app,
    server,
    rooms: roomManager.rooms,
    wss,
    roomManager,
    database
};
