const { randomBytes } = require('node:crypto');

const capability = () => randomBytes(24).toString('base64url');
const send = (ws, message) => ws.send(JSON.stringify(message));

class RoomManager {
    constructor() {
        this.rooms = new Map();
        this.clientToRoom = new Map();
    }

    admit(ws, data) {
        const roomId = data.roomId.trim().toLowerCase();
        const creating = data.type === 'CREATE_ROOM';
        let room = this.rooms.get(roomId);
        const current = this.clientToRoom.get(ws.clientId);
        if (current) {
            if (current !== roomId) return 'ALREADY_JOINED';
            this.confirm(room, room.peers.get(ws.clientId));
            return;
        }
        if (creating) {
            if (room) return 'ROOM_EXISTS';
            room = { roomId, createdAt: Date.now(), peers: new Map(), resumes: new Map(),
                hostId: null, hostEpoch: 1, version: 0, mediaActive: false,
                inviteToken: capability(), expiresAt: Date.now() + 15 * 60000 };
            this.rooms.set(roomId, room);
        } else {
            if (!room) return 'UNKNOWN_ROOM';
            if (data.resumeToken) {
                if (!room.resumes.has(data.resumeToken)) {
                    // A refresh may arrive before the transport reports the old socket closed.
                    const old = [...room.peers.values()].find(p => p.resumeToken === data.resumeToken);
                    if (!old) return 'INVALID_RESUME';
                    this.removeClient(old.ws, true);
                    old.ws.close(1000, 'Membership resumed');
                }
            } else {
                if (data.inviteToken !== room.inviteToken) return 'INVALID_INVITE';
                if (Date.now() >= room.expiresAt) return 'EXPIRED_INVITE';
            }
            if (room.peers.size >= 8) return 'ROOM_FULL';
        }
        clearTimeout(room.resumes.get(data.resumeToken));
        room.resumes.delete(data.resumeToken);
        if (!room.hostId && !room.mediaActive) room.hostId = ws.clientId;
        const role = room.hostId === ws.clientId ? 'host' : 'guest';
        const peer = { ws, clientId: ws.clientId, role, displayName: data.displayName || role, resumeToken: capability() };
        room.peers.set(ws.clientId, peer);
        this.clientToRoom.set(ws.clientId, roomId);
        room.version++;
        if (creating) send(ws, { type: 'ROOM_CREATED', roomId, selfId: ws.clientId, hostId: ws.clientId,
            hostEpoch: room.hostEpoch, inviteToken: room.inviteToken, expiresAt: room.expiresAt });
        this.confirm(room, peer);
        this.broadcastRoomPeerList(roomId);
    }

    confirm(room, peer) {
        send(peer.ws, { type: 'JOINED_ROOM', roomId: room.roomId, clientId: peer.clientId, selfId: peer.clientId,
            role: peer.role, isHost: peer.role === 'host', hostId: room.hostId,
            hostEpoch: room.hostEpoch, roomVersion: room.version, inviteToken: room.inviteToken,
            expiresAt: room.expiresAt, resumeToken: peer.resumeToken });
    }

    broadcastToRoom(roomId, message) {
        const encoded = JSON.stringify({ ...message, roomId });
        for (const peer of this.rooms.get(roomId).peers.values()) {
            if (peer.ws.readyState === 1) peer.ws.send(encoded);
        }
    }

    broadcastRoomPeerList(roomId) {
        const room = this.rooms.get(roomId);
        const peers = Array.from(room.peers.values(), p => ({
            id: p.clientId, role: p.role, displayName: p.displayName, isHost: p.role === 'host'
        }));
        this.broadcastToRoom(roomId, { type: 'ROOM_PEERS', peers, hostId: room.hostId,
            hostEpoch: room.hostEpoch, roomVersion: room.version });
    }

    removeClient(ws, unexpected = false) {
        const id = ws.clientId;
        const roomId = this.clientToRoom.get(id);
        const room = this.rooms.get(roomId);
        if (!room) return;
        const peer = room.peers.get(id);
        this.clientToRoom.delete(id);
        room.peers.delete(id);
        room.version++;
        if (unexpected) {
            const timer = setTimeout(() => {
                room.resumes.delete(peer.resumeToken);
                if (!room.peers.size && !room.resumes.size) this.rooms.delete(roomId);
            }, 15000);
            timer.unref();
            room.resumes.set(peer.resumeToken, timer);
        }
        if (id === room.hostId) {
            room.hostEpoch++;
            const next = !room.mediaActive && room.peers.values().next().value;
            room.hostId = next ? next.clientId : null;
            if (next) next.role = 'host';
            this.broadcastToRoom(roomId, { type: 'HOST_CHANGED', newHostId: room.hostId, hostEpoch: room.hostEpoch });
        }
        if (!room.peers.size && !room.resumes.size) this.rooms.delete(roomId);
        else {
            this.broadcastRoomPeerList(roomId);
            this.broadcastToRoom(roomId, { type: 'PEER_LEFT', peerId: id });
        }
    }

    relaySignal(clientId, targetId, payload) {
        const roomId = this.clientToRoom.get(clientId);
        const peer = this.rooms.get(roomId)?.peers.get(targetId);
        if (!peer || clientId === targetId || peer.ws.readyState !== 1) return false;
        send(peer.ws, { type: 'SIGNAL', roomId, from: clientId, payload });
        return true;
    }

    broadcastChat(clientId, text) {
        const roomId = this.clientToRoom.get(clientId);
        const peer = this.rooms.get(roomId)?.peers.get(clientId);
        if (peer) this.broadcastToRoom(roomId, { type: 'ROOM_CHAT', from: clientId,
            sender: peer.displayName, text, timestamp: Date.now() });
    }
}
module.exports = { RoomManager };
