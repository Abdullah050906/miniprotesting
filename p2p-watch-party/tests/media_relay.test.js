const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const WS=require('ws');
const {relayBroker,verifyTicket,signingKey}=require('../server/relay-tickets');
const {startRelay}=require('../server/media-relay');
const {validate}=require('../server/signaling');
const secret=randomBytes(32).toString('base64url');
const origin='https://test.invalid';

function roomPair(){
    const broker=relayBroker('wss://test.invalid',secret);
    const peer=clientId=>({clientId,readyState:1,send(data){this.reply=JSON.parse(data)}});
    const a=peer('peer_a'), b=peer('peer_b');
    const room={roomId:'unit',generation:'one',peers:new Map([[a.clientId,{ws:a}],[b.clientId,{ws:b}]])};
    return {broker,room,a,b};
}

test('relay requires two matching live members and a fresh pair of tickets per side',t=>{
    t.mock.timers.enable({apis:['Date'],now:1700000000000});
    const {broker,room,a,b}=roomPair();
    const pub=randomBytes(65).toString('base64');
    const req={version:1,type:'RELAY_REQUEST',target:b.clientId,roomId:room.roomId,publicKey:pub};
    assert.equal(validate(req),undefined);
    assert.equal(validate({...req,publicKey:'bad'}),'INVALID_RELAY');
    assert.equal(validate({...req,target:a.clientId,sender:b.clientId}),'INVALID_MESSAGE');
    assert.equal(broker(room,a,'outsider',pub),'TARGET_UNAVAILABLE');
    assert.equal(broker(room,a,a.clientId,pub),'TARGET_UNAVAILABLE');
    assert.equal(broker(room,a,b.clientId,pub),undefined);
    assert.equal(b.reply,undefined);
    assert.equal(broker(room,a,b.clientId,pub),'RELAY_BUSY');
    room.generation='replacement';
    broker(room,b,a.clientId,'second');
    assert.equal(a.reply,undefined);
    t.mock.timers.tick(1100);
    broker(room,a,b.clientId,pub);
    assert.equal(a.reply.pair,b.reply.pair);
    assert.equal(b.reply.remote,pub);
    assert.equal(a.reply.remote,'second');
    const tickets=[...a.reply.tickets,...b.reply.tickets];
    const key=signingKey(secret);
    assert.deepEqual(tickets.map(ticket=>verifyTicket(key,ticket).slot).sort(),[0,1,2,3]);
    assert.equal(verifyTicket(key,tickets[0].replace(/\.\d\./,'.1.')),undefined);
    t.mock.timers.tick(20001);
    assert.equal(verifyTicket(key,tickets[0]),undefined);
});

test('browser encryption rejects replay, reflection, corruption, swapped lanes and room substitution',async()=>{
    const {relayOffer,relayCipher}=await import('../public/js/media-relay.js');
    const {broker,room,a,b}=roomPair();
    const [x,y]=await Promise.all([relayOffer(),relayOffer()]);
    broker(room,a,b.clientId,x.publicKey);
    broker(room,b,a.clientId,y.publicKey);
    assert.equal(x.privateKey.extractable,false);
    const left=await relayCipher(x,a.reply,a.clientId);
    const right=()=>relayCipher(y,b.reply,b.clientId);
    const receive=await right();
    const text=new TextEncoder().encode('verified payload');
    const sealed=await left.seal(0,text);
    assert.equal(Buffer.from(sealed).includes(text),false);
    assert.deepEqual(new Uint8Array(await receive.open(0,sealed)),text);
    await assert.rejects(receive.open(0,sealed));
    await assert.rejects((await right()).open(1,sealed));
    await assert.rejects(left.open(0,sealed));
    const other=await relayCipher(y,{...b.reply,roomId:'wrong'},b.clientId);
    await assert.rejects(other.open(0,sealed));
    new Uint8Array(sealed)[3]^=1;
    await assert.rejects((await right()).open(0,sealed));
});

test('relay refuses bad origin, invalid ticket and duplicates, isolates lanes and shuts down both ends',{timeout:8000},async t=>{
    const {server,wss}=startRelay(0,secret,origin);
    await once(server,'listening');
    const url='ws://127.0.0.1:'+server.address().port;
    const sockets=[];
    t.after(()=>{
        for (const ws of sockets) ws.terminate();
        wss.close();
        server.close();
    });
    const foreign=new WS(url,{origin:'https://foreign.invalid'});
    await assert.rejects(once(foreign,'open'),/401/);
    const open=async()=>{
        const ws=new WS(url,{origin});
        sockets.push(ws);
        await once(ws,'open');
        return ws;
    };
    const {broker,room,a,b}=roomPair();
    broker(room,a,b.clientId,'a');
    broker(room,b,a.clientId,'b');
    const tickets=[...a.reply.tickets,...b.reply.tickets];
    const invalid=await open();
    invalid.send('not a ticket');
    await once(invalid,'close');
    const clients=await Promise.all(tickets.map(open));
    const ready=Promise.all(clients.map(c=>once(c,'message')));
    clients.forEach((c,i)=>c.send(tickets[i]));
    for(const [data] of await ready)assert.equal(data.toString(),'READY');
    const duplicate=await open();
    duplicate.send(tickets[0]);
    await once(duplicate,'close');
    const bulk=randomBytes(1024),control=randomBytes(32);
    const arrival=Promise.all([once(clients[2],'message'),once(clients[3],'message')]);
    clients[0].send(bulk);
    clients[1].send(control);
    const [[x],[y]]=await arrival;
    assert.deepEqual(x,bulk);
    assert.deepEqual(y,control);
    const closed=Promise.all(clients.map(c=>once(c,'close')));
    clients[2].close();
    await closed;
    const replay=await open();
    replay.send(tickets[0]);
    await once(replay,'close');
});
