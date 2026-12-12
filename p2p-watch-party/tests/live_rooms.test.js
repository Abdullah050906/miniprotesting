const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WS = require('ws');

test('Live room lifecycle with three WebSocket clients', { timeout: 8000 }, async t => {
    process.env.PORT = '0';
    const { server, wss } = require('../server');
    const sockets = [];
    t.after(() => {
        for (const socket of sockets) socket.terminate();
        wss.close();
        server.close();
    });
    await once(server, 'listening');
    const address = '127.0.0.1:' + server.address().port;
    const status = async () => (await fetch('http://' + address + '/api/status')).json();
    assert.equal((await status()).totalRooms, 0);
    async function join(roomId, role) {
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
        send({ type: 'NTP_PING', t0: Date.now() });
        await receive('NTP_PONG');
        send({ type: 'JOIN_ROOM', roomId, role });
        const joined = await receive('JOINED_ROOM');
        assert.equal(joined.role, role);
        return { socket, clientId, receive, send, messages };
    }
    const host = await join('A', 'host');
    const guest = await join('a', 'guest');
    const other = await join('b', 'host');
    assert.equal((await status()).totalRooms, 2);
    host.send({ target: other.clientId, payload: 'outside' });
    host.send({ target: guest.clientId, payload: 'inside' });
    host.send({ type: 'ROOM_CHAT', text: 'hello' });
    assert.equal((await guest.receive('SIGNAL')).payload, 'inside');
    assert.equal((await guest.receive('ROOM_CHAT')).text, 'hello');
    host.socket.close();
    assert.equal((await guest.receive('HOST_CHANGED')).newHostId, guest.clientId);
    other.send({ type: 'NTP_PING', t0: Date.now() });
    await other.receive('NTP_PONG');
    assert.ok(!other.messages.some(m => ['SIGNAL', 'ROOM_CHAT', 'HOST_CHANGED'].includes(m.type)));
    for (const peer of [guest, other]) {
        peer.socket.close();
        await once(peer.socket, 'close');
    }
    assert.equal((await status()).totalRooms, 0);
});
