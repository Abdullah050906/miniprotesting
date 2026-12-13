const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {fork}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const WS=require('ws');
const {Repository}=require('../server/database');

test('separate Node processes restart a live room without resurrecting a host',{timeout:20000},async t=>{
    const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'live-db-'));
    const file=path.join(dir,'test.sqlite');
    let child;
    const sockets=[];
    async function start(){
        child=fork(path.join(__dirname,'state_server.cjs'),[],{
            env:{...process.env,WATCH_DB:file},windowsHide:true});
        const [port]=await once(child,'message');
        return async()=>{
            const ws=new WS('ws://127.0.0.1:'+port);
            sockets.push(ws);
            const messages=[];
            ws.on('message',raw=>messages.push(JSON.parse(raw)));
            async function take(type){
                while(!messages.some(m=>m.type===type)) await once(ws,'message');
                return messages.splice(messages.findIndex(m=>m.type===type),1)[0];
            }
            await take('WELCOME');
            return {take,send:(type,payload,messageId)=>ws.send(JSON.stringify({
                version:1,type,roomId:'restart',payload,messageId
            }))};
        };
    }
    async function stop(){
        child.send('stop');
        const [code]=await once(child,'exit');
        assert.equal(code,0);
    }
    t.after(async()=>{
        for(const ws of sockets)ws.terminate();
        if(child && child.exitCode===null){child.kill();await once(child,'exit')}
        fs.rmSync(dir,{recursive:true,force:true});
    });
    const connect=await start();
    const [a,b]=await Promise.all([connect(),connect()]);
    a.send('CREATE_ROOM',{},'create');
    const {inviteToken,resumeToken}=await a.take('JOINED_ROOM');
    b.send('JOIN_ROOM',{inviteToken},'join');
    await b.take('JOINED_ROOM');
    a.send('MEDIA_ACTIVE',{mediaId:'m',digest:'f'.repeat(64),hostEpoch:1,sequence:1},'media');
    await a.take('COMMITTED');
    for(const p of [a,b]){
        p.send('PEER_PROGRESS',{mediaId:'m',sequence:1,chunks:5,bufferedMs:500},'progress');
        p.send('ROOM_CHAT',{text:'concurrent'},'same');
        p.send('ROOM_CHAT',{text:'concurrent'},'same');
    }
    for(const p of [a,b])for(let n=0;n<2;n++)await p.take('COMMITTED');
    const control={mediaId:'m',sequence:2,hostEpoch:1,position:1,rate:1,state:'paused',action:'pause'};
    b.send('PLAY_CONTROL',control,'forged');
    assert.equal((await b.take('PROTOCOL_ERROR')).code,'HOST_REQUIRED');
    a.send('PLAY_CONTROL',control,'pause');
    await a.take('COMMITTED');
    await stop();
    const reconnect=await start();
    const c=await reconnect();
    c.send('JOIN_ROOM',{inviteToken},'old');
    assert.equal((await c.take('PROTOCOL_ERROR')).code,'INVALID_INVITE');
    c.send('JOIN_ROOM',{resumeToken},'resume');
    const joined=await c.take('JOINED_ROOM');
    assert.equal(joined.hostId,null);
    assert.equal(joined.hostEpoch,2);
    assert.equal(joined.role,'guest');
    await stop();
    const db=new Repository(file);
    try {
        const events=db.db.prepare('SELECT * FROM events').all();
        assert.equal(events.filter(e=>e.kind==='ROOM_CHAT').length,2);
        assert.equal(events.filter(e=>e.kind==='PLAY_CONTROL').length,1);
        assert.equal(events.filter(e=>e.kind==='AUTHORITY_DENIED').length,1);
        assert.equal(db.db.prepare('SELECT count(*) n FROM diagnostics').get().n,2);
        assert.equal(db.recover()[0].control.action,'pause');
    } finally {db.close()}
});
