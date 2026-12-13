const {verifier}=require('./database');
const {Compactor}=require('./state-compaction');
const { randomUUID, randomBytes } = require('node:crypto');

const capability = () => randomBytes(24).toString('base64url');
const send = (ws, message) => ws.send(JSON.stringify(message));

class RoomManager {
    constructor(database,enabled=true) {
        this.rooms = new Map();
        this.clientToRoom = new Map();
        this.database=database;
        this.compactor=new Compactor(batch=>{
            for (const d of database.diagnostics(batch)) {
                const room=this.rooms.get(d.roomId);
                if (room?.generation===d.generation && room.peers.has(d.peerId) && room.media?.id===d.mediaId)
                    this.broadcastToRoom(d.roomId,{type:d.type,peerId:d.peerId,mediaId:d.mediaId,
                        sequence:d.sequence,value:d.value});
            }
        },enabled);
        for (const stored of database?.recover() || []) {
            const {members,detached,...room}=stored;
            room.peers=new Map();
            room.resumes=new Map();
            // A clean departure already fenced the previous host. A crash did not.
            if (room.hostId) room.hostEpoch++;
            room.hostId=null;
            room.version++;
            room.inviteToken=capability();
            room.expiresAt=Date.now()+900000;
            for (const member of members) detached.push([member.proof,Date.now()+15000]);
            for (const [proof,until] of detached) if (until>Date.now())
                room.resumes.set(proof,this.expiration(room.roomId,proof,until));
            const closed=!room.resumes.size;
            database.commit(room,[{kind:'RECOVERED',body:{hostEpoch:room.hostEpoch,closed}}],closed);
            if (!closed) this.rooms.set(room.roomId,room);
        }
    }

    transition(room,patch,events,closed=false) {
        const next={...room,...patch};
        this.database?.commit(next,events,closed);
        Object.assign(room,next);
    }

    expiration(roomId,proof,until) {
        const timer=setTimeout(()=>{
            const room=this.rooms.get(roomId);
            if (room?.resumes.get(proof)?.timer!==timer) return;
            const resumes=new Map(room.resumes);
            resumes.delete(proof);
            const closed=!room.peers.size && !resumes.size;
            try {
                this.transition(room,{resumes},[{kind:closed?'ROOM_CLOSED':'RESUME_EXPIRED'}],closed);
                if (closed) this.rooms.delete(roomId);
            } catch (error) {
                console.error('Expiry transaction failed',error);
                room.resumes.set(proof,this.expiration(roomId,proof,Date.now()+1000));
                room.resumes.get(proof).until=until;
            }
        },Math.max(0,until-Date.now()));
        timer.unref();
        return {timer,until};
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
            room = { generation:randomUUID(), roomId, createdAt: Date.now(), peers: new Map(), resumes: new Map(),
                hostId: null, hostEpoch: 1, version: 0, mediaActive: false,
                inviteToken: capability(), expiresAt: Date.now() + 15 * 60000 };

        } else {
            if (!room) return 'UNKNOWN_ROOM';
            if (data.resumeToken) {
                if (!(room.resumes.get(verifier(data.resumeToken))?.until>Date.now())) {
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
        const proof=data.resumeToken && verifier(data.resumeToken);
        const next={...room,peers:new Map(room.peers),resumes:new Map(room.resumes),version:room.version+1};
        next.resumes.delete(proof);
        if (!next.hostId && !next.mediaActive) next.hostId=ws.clientId;
        const role=next.hostId===ws.clientId?'host':'guest';
        const peer={ws,clientId:ws.clientId,role,displayName:data.displayName||role,resumeToken:capability()};
        next.peers.set(ws.clientId,peer);
        const events=[{kind:'JOINED_ROOM',peer:ws.clientId,body:{role,name:peer.displayName,version:next.version}}];
        if (creating) events.unshift({kind:'ROOM_CREATED',body:{hostId:ws.clientId}});
        this.database?.commit(next,events);
        clearTimeout(room.resumes.get(proof)?.timer);
        Object.assign(room,next);
        this.rooms.set(roomId,room);
        this.clientToRoom.set(ws.clientId,roomId);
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
        this.compactor.flush(Infinity,room.generation);
        const next={...room,version:room.version+1,peers:new Map(room.peers),resumes:new Map(room.resumes)};
        next.peers.delete(id);
        const proof=verifier(peer.resumeToken);
        if (unexpected) next.resumes.set(proof,this.expiration(roomId,proof,Date.now()+15000));
        const events=[{kind:'PEER_LEFT',peer:id,body:{unexpected,version:next.version}}];
        let change;
        if (id===room.hostId) {
            next.hostEpoch++;
            const promoted=!room.mediaActive && next.peers.values().next().value;
            next.hostId=promoted ? promoted.clientId : null;
            if (promoted) next.peers.set(next.hostId,{...promoted,role:'host'});
            change={type:'HOST_CHANGED',newHostId:next.hostId,hostEpoch:next.hostEpoch};
            events.push({kind:change.type,body:change});
        }
        const closed=!next.peers.size && !next.resumes.size;
        if (closed) events.push({kind:'ROOM_CLOSED'});
        this.database?.commit(next,events,closed);
        this.clientToRoom.delete(id);
        Object.assign(room,next);
        if (closed) this.rooms.delete(roomId);
        else {
            if (change) this.broadcastToRoom(roomId,change);
            this.broadcastRoomPeerList(roomId);
            this.broadcastToRoom(roomId,{type:'PEER_LEFT',peerId:id});
        }
    }

    // Only validated, room-scoped messages reach this boundary.
    record(ws,room,data,id=randomUUID()) {
        const peer=ws.clientId, kind=data.type;
        const event={kind,peer,id,body:data};
        if (kind==='PEER_PROGRESS') {
            if (!room.media || data.mediaId!==room.media.id) return 'STALE_MEDIA';
            this.compactor.offer({generation:room.generation,roomId:room.roomId,mediaId:data.mediaId,
                peerId:peer,type:kind,sequence:data.sequence,value:{chunks:data.chunks,bufferedMs:data.bufferedMs}},ws.rtt);
            return;
        }
        const old=this.database.find.get(room.generation,peer,id);
        if (old) return old.kind===kind && old.body===JSON.stringify(data) ? undefined : 'EVENT_CONFLICT';
        if (kind==='ROOM_CHAT' || kind==='CHUNK_INTEGRITY') {
            if (kind==='CHUNK_INTEGRITY' && room.media?.id!==data.mediaId) return 'STALE_MEDIA';
            this.database.append(room,event);
            if (kind==='ROOM_CHAT') this.broadcastChat(peer,data.text);
            return;
        }
        if (room.hostId!==peer) {
            this.database.append(room,{kind:'AUTHORITY_DENIED',peer,body:{kind}});
            return 'HOST_REQUIRED';
        }
        if (kind==='MEDIA_ACTIVE' && !data.mediaId) {
            // Legacy host announcement carries no recoverable manifest.
            if (room.media) return 'STALE_MEDIA';
            this.transition(room,{mediaActive:true},[event]);
            return;
        }
        if (data.hostEpoch!==room.hostEpoch) return 'STALE_EPOCH';
        if (data.sequence<=(room.control?.sequence??room.media?.sequence??0)) return 'STALE_SEQUENCE';
        if (kind==='MEDIA_ACTIVE') {
            this.compactor.flush(Infinity,room.generation);
            const media={id:data.mediaId,digest:data.digest,sequence:data.sequence};
            this.transition(room,{mediaActive:true,media,control:null},[event]);
        } else {
            if (data.mediaId!==room.media?.id) return 'STALE_MEDIA';
            this.transition(room,{control:data},[event]);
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
