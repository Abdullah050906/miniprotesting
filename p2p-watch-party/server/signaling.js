const { randomUUID, randomBytes } = require('node:crypto');
const { createClockPong } = require('./clock-sync');

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (obj, allowed) => Object.keys(obj).every(key => allowed.includes(key));
const string = (value, max) => typeof value === 'string' && value.length <= max;
const id = value => string(value, 80) && /^[\w-]+$/.test(value);
const roomName = value => string(value, 80) && /^[\w-]{1,64}$/.test(value.trim());
const fields = {
    CREATE_ROOM: ['roomId', 'displayName', 'role'],
    JOIN_ROOM: ['roomId', 'displayName', 'role', 'inviteToken', 'resumeToken'],
    LEAVE_ROOM: ['roomId'], GET_INVITE: ['roomId'], MEDIA_ACTIVE: ['roomId','mediaId','digest','hostEpoch','sequence'],
    PLAY_CONTROL: ['roomId','mediaId','hostEpoch','sequence','action','position','state','rate'],
    PEER_PROGRESS: ['roomId','mediaId','sequence','chunks','bufferedMs'],
    CHUNK_INTEGRITY: ['roomId','mediaId','index'],
    RELAY_REQUEST: ['roomId','target','publicKey'],
    SIGNAL: ['roomId', 'target', 'payload'], ROOM_CHAT: ['roomId', 'text', 'sender'],
    NTP_PING: ['t1', 't0']
};

function validSignal(p) {
    if (!object(p) || Object.keys(p).length !== 1) return false;
    if (p.restartIce === true || p.reconnect === true) return true;
    for (const type of ['offer', 'answer']) {
        const desc = p[type];
        if (object(desc)) return keys(desc, ['type', 'sdp']) && desc.type === type &&
            string(desc.sdp, 60000) && desc.sdp.startsWith('v=0');
    }
    const ice = p.ice;
    return object(ice) && keys(ice, ['candidate', 'sdpMid', 'sdpMLineIndex', 'usernameFragment']) &&
        string(ice.candidate, 4096) && (ice.sdpMid == null || string(ice.sdpMid, 256)) &&
        (ice.usernameFragment == null || string(ice.usernameFragment, 256)) &&
        (ice.sdpMLineIndex == null || Number.isInteger(ice.sdpMLineIndex) && ice.sdpMLineIndex >= 0 && ice.sdpMLineIndex <= 65535);
}

// Normalize the v1 envelope once. Unversioned clients retain their flat wire format.
function unpack(frame) {
    if (!object(frame) || frame.version !== 1 || !Object.hasOwn(frame, 'messageId')) return frame;
    if (!id(frame.messageId) || !object(frame.payload) ||
        !keys(frame, ['version', 'type', 'messageId', 'roomId', 'payload'])) return null;
    if (['SIGNAL_OFFER', 'SIGNAL_ANSWER', 'SIGNAL_ICE'].includes(frame.type)) {
        const key = frame.type.slice(7).toLowerCase();
        if (!keys(frame.payload, ['target', key])) return null;
        return { type: 'SIGNAL', version: 1, roomId: frame.roomId, target: frame.payload.target,
            payload: { [key]: frame.payload[key] } };
    }
    if (typeof frame.type !== 'string' || !Object.hasOwn(fields, frame.type) || !keys(frame.payload, fields[frame.type])) return null;
    if (frame.roomId !== undefined && Object.hasOwn(frame.payload, 'roomId')) return null;
    const data = { ...frame.payload, type: frame.type, version: 1 };
    if (frame.roomId !== undefined) data.roomId = frame.roomId;
    if (data.type === 'CREATE_ROOM' && data.roomId === undefined) data.roomId = randomUUID();
    return data;
}

function validate(data) {
    if (!object(data)) return 'INVALID_MESSAGE';
    if (data.version !== undefined && data.version !== 1) return 'UNSUPPORTED_VERSION';
    if (!data.type && data.target && data.version === undefined) data.type = 'SIGNAL';
    if (typeof data.type !== 'string' || !Object.hasOwn(fields, data.type)) return 'UNKNOWN_TYPE';
    if (!keys(data, ['type', 'version', ...fields[data.type]])) return 'INVALID_MESSAGE';
    if (data.type === 'NTP_PING') return Number.isFinite(data.t1 ?? data.t0) ? null : 'INVALID_CLOCK';
    if ((data.version === 1 || data.roomId !== undefined || ['CREATE_ROOM', 'JOIN_ROOM'].includes(data.type)) &&
        !roomName(data.roomId)) return 'INVALID_ROOM';
    if (['CREATE_ROOM', 'JOIN_ROOM'].includes(data.type)) {
        if (data.displayName !== undefined && !string(data.displayName, 80)) return 'INVALID_NAME';
        if (data.role !== undefined && !['host','guest'].includes(data.role)) return 'INVALID_ROLE';
        for (const value of [data.inviteToken, data.resumeToken]) if (value !== undefined && !id(value)) return 'INVALID_TOKEN';
    }
    const positive=n=>Number.isSafeInteger(n) && n>0;
    const count=n=>Number.isSafeInteger(n) && n>=0 && n<=16384;
    if (['PLAY_CONTROL','MEDIA_ACTIVE','PEER_PROGRESS','CHUNK_INTEGRITY'].includes(data.type)) {
        if (data.type==='MEDIA_ACTIVE' && keys(data,['roomId','version','type'])) return;
        if (!id(data.mediaId) || data.type!=='CHUNK_INTEGRITY' && !positive(data.sequence)) return 'INVALID_STATE';
        if (data.type==='PEER_PROGRESS' && (!count(data.chunks) || !Number.isSafeInteger(data.bufferedMs) ||
            data.bufferedMs<0 || data.bufferedMs>86400000)) return 'INVALID_PROGRESS';
        if (data.type==='CHUNK_INTEGRITY' && (!count(data.index) || data.index>=16384)) return 'INVALID_INDEX';
        if (['MEDIA_ACTIVE','PLAY_CONTROL'].includes(data.type) && !positive(data.hostEpoch)) return 'INVALID_EPOCH';
        if (data.type==='MEDIA_ACTIVE' && (typeof data.digest!=='string' || !/^[0-9a-f]{64}$/.test(data.digest)))
            return 'INVALID_DIGEST';
        if (data.type==='PLAY_CONTROL' && (!['play','pause','seek','snapshot'].includes(data.action) ||
            !['playing','paused'].includes(data.state) || !Number.isFinite(data.position) || data.position<0 ||
            !Number.isFinite(data.rate) || data.rate<=0 || data.rate>16)) return 'INVALID_CONTROL';
    }
    if (data.type === 'ROOM_CHAT' && (!string(data.text, 2000) || !data.text.trim() ||
        data.sender !== undefined && !string(data.sender, 80))) return 'INVALID_CHAT';
    if (data.type==='RELAY_REQUEST' && (data.version!==1 || !id(data.target) ||
        typeof data.publicKey!=='string' || !/^[A-Za-z0-9+/]{87}=$/.test(data.publicKey))) return 'INVALID_RELAY';
    if (data.type === 'SIGNAL' && (!id(data.target) || !validSignal(data.payload))) return 'INVALID_SIGNAL';
}

function createSignalingHandler(manager,relay=null) {
    return function handleConnection(ws) {
        ws.clientId = 'peer_' + randomUUID();
        ws.isAlive = true;
        ws.probe=()=>{
            ws.nonce=randomUUID();
            ws.probedAt=performance.now();
            ws.ping(ws.nonce);
        };
        ws.on('pong', bytes=>{
            if (!ws.nonce || bytes.toString()!==ws.nonce) return;
            ws.isAlive=true;
            ws.nonce=null;
            ws.rtt=performance.now()-ws.probedAt;
            try { manager.compactor.adapt(ws.clientId,ws.rtt); }
            catch (err) { console.error('RTT flush failed',err); }
        });
        ws.probe();
        const send = data => ws.send(JSON.stringify(data));
        const error = code => send({ type: 'PROTOCOL_ERROR', code });
        send({ type: 'WELCOME', clientId: ws.clientId, mediaRelay: !!relay, protocolVersion: 1, durableState:1, serverTime: Date.now() });
        let start = Date.now(), count = 0;
        function handle(raw,binary) {
            const receivedAt = Date.now();
            if (ws.readyState !== 1) return;
            if (Date.now() - start >= 1000) { start = Date.now(); count = 0; }
            if (++count > 200) return ws.close(1008, 'Rate limit');
            if (binary) return error('TEXT_REQUIRED');
            let data;
            try { data = JSON.parse(raw); } catch { return error('INVALID_JSON'); }
            const messageId = object(data) && id(data.messageId) ? data.messageId : undefined;
            data = unpack(data);
            const invalid = validate(data);
            if (invalid) return send({ type: 'PROTOCOL_ERROR', code: invalid, messageId, retryable: false });
            if (data.type === 'NTP_PING') return send(createClockPong(data.t1 ?? data.t0, receivedAt));
            if (['CREATE_ROOM', 'JOIN_ROOM'].includes(data.type)) {
                const denied = manager.admit(ws, data);
                if (denied) error(denied);
                return;
            }
            const roomId = manager.clientToRoom.get(ws.clientId);
            if (!roomId) return error('NOT_JOINED');
            if (data.roomId !== undefined && data.roomId.trim().toLowerCase() !== roomId) return error('ROOM_MISMATCH');
            const room = manager.rooms.get(roomId);
            switch (data.type) {
            case 'RELAY_REQUEST': {
                const denied=relay ? relay(room,ws,data.target,data.publicKey) : 'RELAY_UNAVAILABLE';
                if (denied) error(denied);
                break;
            }
            case 'SIGNAL':
                if (!manager.relaySignal(ws.clientId, data.target, data.payload)) error('TARGET_UNAVAILABLE');
                break;
            case 'ROOM_CHAT':
            case 'MEDIA_ACTIVE':
            case 'PLAY_CONTROL':
            case 'CHUNK_INTEGRITY':
            case 'PEER_PROGRESS': {
                const denied=manager.record(ws,room,data,messageId);
                if (denied) send({type:'PROTOCOL_ERROR',code:denied,messageId});
                else if (messageId && data.type!=='PEER_PROGRESS') send({type:'COMMITTED',messageId});
                break;
            }
            case 'LEAVE_ROOM':
                manager.removeClient(ws);
                send({ type: 'LEFT_ROOM', roomId });
                break;
            case 'GET_INVITE':
                if (Date.now() >= room.expiresAt) {
                    room.inviteToken = randomBytes(24).toString('base64url');
                    room.expiresAt = Date.now() + 15 * 60000;
                }
                send({ type: 'INVITE', roomId, inviteToken: room.inviteToken, expiresAt: room.expiresAt });
            }
        }
        ws.on('message',(raw,binary)=>{
            try { handle(raw,binary); }
            catch (err) {
                console.error('Signaling transaction failed',err);
                if (ws.readyState===1) error('PERSISTENCE_FAILED');
            }
        });
        function detach() {
            try { manager.removeClient(ws,true); }
            catch (err) {
                console.error('Disconnect transaction failed',err);
                setTimeout(detach,1000).unref();
            }
        }
        ws.on('close',detach);
        ws.on('error',err=>console.warn('Socket error',err.message));
    };
}
module.exports = { createSignalingHandler, validate, unpack };
