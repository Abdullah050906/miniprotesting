const test = require('node:test');
const assert = require('node:assert/strict');

async function setup(t) {
    const {SignalingClient} = await import('../public/js/signaling-client.js');
    t.mock.timers.enable({apis:['setTimeout','Date']});
    const native = globalThis.WebSocket;
    const opened = [], closed = [], messages = [];
    let replaced = 0;
    globalThis.WebSocket = class {
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor() { opened.push(this); this.readyState=0; }
        open() { this.readyState=1; this.onopen(); }
        close(code,reason) { this.readyState=3; this.onclose?.({code,reason}); }
        message(type) { this.onmessage({data:JSON.stringify({type})}); }
    };
    const client = new SignalingClient('ws://example.invalid',{
        onClose: d => closed.push(d),
        onReplaced: () => replaced++,
        onMessage: m => messages.push(m.type)
    });
    t.after(() => { client.close(); globalThis.WebSocket = native; });
    return {client, opened, closed, messages, replaced:()=>replaced};
}

test('repeated upgrades without admission stop, then manual retry starts one new connection',async t=>{
    const {client,opened,closed} = await setup(t);
    client.connect();
    for (let i=0;i<=10;i++) {
        assert.equal(opened.length,i+1);
        opened[i].open();
        opened[i].close();
        if (i<10) {
            const base = Math.min(4000,400*2**i);
            assert.ok(closed[i]>=base && closed[i]<base+200);
        }
        t.mock.timers.tick(4200);
    }
    assert.equal(closed.at(-1),0);
    assert.equal(opened.length,11);
    client.retry();
    client.retry();
    assert.equal(opened.length,12);
    client.close();
    t.mock.timers.tick(90000);
    assert.equal(closed.length,11);
    assert.equal(opened.length,12);
});

test('handshake and admission expire independently, stale events cannot affect a replacement',async t=>{
    const {client,closed,opened,messages} = await setup(t);
    const first = client.connect();
    t.mock.timers.tick(8000);
    assert.equal(first.readyState,3);
    client.retry();
    const second = opened.at(-1);
    second.open();
    t.mock.timers.tick(7900);
    assert.equal(opened.length,2);
    second.message('WELCOME');
    client.expectReply();
    t.mock.timers.tick(300);
    second.message('NTP_PONG');
    first.message('JOINED_ROOM');
    first.close();
    assert.deepEqual(messages,['WELCOME','NTP_PONG']);
    assert.equal(closed.length,1);
    t.mock.timers.tick(7700);
    assert.equal(closed.length,2);
    assert.equal(second.readyState,3);
});

test('a confirmed stable session resets backoff and cannot be reclaimed from a replacement tab',async t=>{
    const {client,closed,opened,replaced} = await setup(t);
    client.connect().close();
    t.mock.timers.tick(600);
    const ws = opened.at(-1);
    ws.open();
    client.confirmed();
    t.mock.timers.tick(20000);
    assert.equal(closed.length,1);
    ws.close();
    assert.ok(closed[1]<600);
    t.mock.timers.tick(600);
    opened.at(-1).close(1000,'Membership resumed');
    client.retry();
    t.mock.timers.tick(60000);
    assert.equal(replaced(),1);
    assert.equal(opened.length,3);
});
