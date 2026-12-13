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
    LEAVE_ROOM: ['roomId'], GET_INVITE: ['roomId'], MEDIA_ACTIVE: ['roomId'],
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
    if (data.type === 'ROOM_CHAT' && (!string(data.text, 2000) || !data.text.trim() ||
        data.sender !== undefined && !string(data.sender, 80))) return 'INVALID_CHAT';
    if (data.type === 'SIGNAL' && (!id(data.target) || !validSignal(data.payload))) return 'INVALID_SIGNAL';
}

function createSignalingHandler(manager) {
    return function handleConnection(ws) {
        ws.clientId = 'peer_' + randomUUID();
        ws.isAlive = true;
        ws.on('pong', () => { ws.isAlive = true; });
        const send = data => ws.send(JSON.stringify(data));
        const error = code => send({ type: 'PROTOCOL_ERROR', code });
        send({ type: 'WELCOME', clientId: ws.clientId, protocolVersion: 1, serverTime: Date.now() });
        let start = Date.now(), count = 0;
        ws.on('message', (raw, binary) => {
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
            case 'SIGNAL':
                if (!manager.relaySignal(ws.clientId, data.target, data.payload)) error('TARGET_UNAVAILABLE');
                break;
            case 'ROOM_CHAT': manager.broadcastChat(ws.clientId, data.text); break;
            case 'LEAVE_ROOM':
                manager.removeClient(ws);
                send({ type: 'LEFT_ROOM', roomId });
                break;
            case 'MEDIA_ACTIVE':
                if (room.hostId !== ws.clientId) return error('HOST_REQUIRED');
                room.mediaActive = true;
                break;
            case 'GET_INVITE':
                if (Date.now() >= room.expiresAt) {
                    room.inviteToken = randomBytes(24).toString('base64url');
                    room.expiresAt = Date.now() + 15 * 60000;
                }
                send({ type: 'INVITE', roomId, inviteToken: room.inviteToken, expiresAt: room.expiresAt });
            }
        });
        ws.on('close', () => manager.removeClient(ws, true));
        // ws sends the protocol close frame on a parser error; let close own cleanup.
        ws.on('error', () => manager.removeClient(ws, true));
    };
}
module.exports = { createSignalingHandler, validate, unpack };
