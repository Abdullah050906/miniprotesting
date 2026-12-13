process.env.WATCH_DB=':memory:';
﻿const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WS = require('ws');
const { server, wss, roomManager } = require('../server/index');

test('Live signaling admission, routing, departure and recovery', { timeout: 12000 }, async t => {
    const sockets = [];
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = '127.0.0.1:' + server.address().port;
    const status = async () => (await fetch('http://' + address + '/api/status')).json();
    t.after(() => {
        for (const socket of sockets) socket.terminate();
        wss.close();
        server.close();
    });
    async function connect() {
        const socket = new WS('ws://' + address);
        sockets.push(socket);
        const messages = [];
        socket.on('message', raw => messages.push(JSON.parse(raw)));
        async function receive(type) {
            while (!messages.some(m => m.type === type)) await once(socket, 'message');
            return messages.splice(messages.findIndex(m => m.type === type), 1)[0];
        }
        const send = data => socket.send(JSON.stringify(data));
        const { clientId } = await receive('WELCOME');
        return { socket, clientId, receive, send, messages };
    }
    const [host, b, c, d, extra, other] = await Promise.all(Array.from({length:6}, connect));
    assert.equal(new Set([host,b,c,d,extra,other].map(p => p.clientId)).size, 6);
    async function denied(peer, message, code) {
        peer.send(message);
        assert.equal((await peer.receive('PROTOCOL_ERROR')).code, code);
    }
    for (const raw of ['{', 'null','[]','{"type":{"toString":1}}']) {
        host.socket.send(raw);
        await host.receive('PROTOCOL_ERROR');
    }
    host.socket.send(Buffer.from('abc'));
    assert.equal((await host.receive('PROTOCOL_ERROR')).code, 'TEXT_REQUIRED');
    await denied(host,{type:'JOIN_ROOM', roomId:'a'},'UNKNOWN_ROOM');
    await denied(host,{type:'CREATE_ROOM',roomId:'x',version:99},'UNSUPPORTED_VERSION');
    assert.equal((await status()).totalRooms, 0);
    host.send({type:'CREATE_ROOM',roomId:' A ',displayName:'Alice'});
    const first = await host.receive('JOINED_ROOM');
    const join = {type:'JOIN_ROOM',roomId:'a',inviteToken:first.inviteToken,role:'host'};
    assert.equal(first.role,'host');
    await denied(other,{type:'CREATE_ROOM',roomId:'a'},'ROOM_EXISTS');
    other.send({type:'CREATE_ROOM',roomId:'b'});
    const second = await other.receive('JOINED_ROOM');
    await denied(b,{...join,inviteToken:second.inviteToken},'INVALID_INVITE');
    for (const peer of [b,c,d]) peer.send(join);
    const joined = await Promise.all([b,c,d].map(p => p.receive('JOINED_ROOM')));
    assert.ok(joined.every(m => m.role === 'guest' && m.hostId === host.clientId));
    const live = roomManager.rooms.get('a');
    const expected = [...live.peers.keys()][1];
    host.send(join);
    assert.equal((await host.receive('JOINED_ROOM')).hostEpoch,1);
    assert.equal(live.peers.size,4);
    const more = await Promise.all(Array.from({length:4}, connect));
    for (const peer of more) peer.send(join);
    await Promise.all(more.map(peer => peer.receive('JOINED_ROOM')));
    assert.equal(live.peers.size,8);
    await denied(extra,join,'ROOM_FULL');
    for (const peer of more) {
        peer.send({type:'LEAVE_ROOM'});
        await peer.receive('LEFT_ROOM');
    }
    assert.equal(live.peers.size,4);
    const signal = {type:'SIGNAL',version:1,roomId:'a',target:b.clientId,payload:{reconnect:true}};
    await denied(host,{...signal,roomId:'b'},'ROOM_MISMATCH');
    await denied(host,{...signal,target:other.clientId},'TARGET_UNAVAILABLE');
    await denied(host,{...signal,payload:{offer:{type:'answer',sdp:'wrong'}}},'INVALID_SIGNAL');
    host.send(signal);
    assert.equal((await b.receive('SIGNAL')).from,host.clientId);
    host.send({type:'ROOM_CHAT',sender:'Mallory',text:'hello'});
    assert.equal((await b.receive('ROOM_CHAT')).sender,'Alice');
    other.send({type:'NTP_PING',t1:123});
    const clock = await other.receive('NTP_PONG');
    assert.equal(clock.t1,123);
    assert.ok(clock.t3 >= clock.t2);
    assert.ok(!other.messages.some(m => ['SIGNAL','ROOM_CHAT','HOST_CHANGED'].includes(m.type)));
    host.socket.terminate();
    const change = await b.receive('HOST_CHANGED');
    assert.equal(change.newHostId,expected);
    assert.equal(change.hostEpoch,2);
    extra.send({type:'JOIN_ROOM',roomId:'a',resumeToken:first.resumeToken});
    assert.equal((await extra.receive('JOINED_ROOM')).role,'guest');
    await denied(extra,{type:'MEDIA_ACTIVE',roomId:'a'},'HOST_REQUIRED');
    extra.send({type:'LEAVE_ROOM',roomId:'a'});
    await extra.receive('LEFT_ROOM');
    await denied(extra,{type:'JOIN_ROOM',roomId:'a',resumeToken:first.resumeToken},'INVALID_RESUME');
    live.expiresAt = Date.now() - 1;
    await denied(extra,join,'EXPIRED_INVITE');
    const next = [b,c,d].find(p => p.clientId === expected);
    next.send({type:'MEDIA_ACTIVE',roomId:'a'});
    next.send({type:'LEAVE_ROOM',roomId:'a'});
    await next.receive('LEFT_ROOM');
    assert.equal(live.hostId,null);
    for (const peer of [b,c,d,other].filter(p => p !== next)) {
        peer.send({type:'LEAVE_ROOM'});
        await peer.receive('LEFT_ROOM');
    }
    assert.equal((await status()).totalRooms,0);
    other.send({type:'CREATE_ROOM',roomId:'overlap'});
    const active = await other.receive('JOINED_ROOM');
    b.send({type:'JOIN_ROOM',roomId:'overlap',inviteToken:active.inviteToken});
    await b.receive('JOINED_ROOM');
    extra.send({type:'JOIN_ROOM',roomId:'overlap',resumeToken:active.resumeToken});
    const replacement = await extra.receive('JOINED_ROOM');
    assert.equal(replacement.role,'guest');
    assert.equal(replacement.hostId,b.clientId);
    assert.equal(replacement.hostEpoch,2);
    assert.equal(roomManager.rooms.get('overlap').peers.size,2);
    await denied(c,{type:'JOIN_ROOM',roomId:'overlap',resumeToken:active.resumeToken},'INVALID_RESUME');
    for (const member of [extra,b]) {
        member.send({type:'LEAVE_ROOM'});
        await member.receive('LEFT_ROOM');
    }
    assert.equal((await status()).totalRooms,0);
    const closed = once(extra.socket,'close');
    extra.socket.send('x'.repeat(65537));
    assert.equal((await closed)[0],1009);
});
