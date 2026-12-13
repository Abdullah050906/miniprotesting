// Two real loopback WebSockets. Count UTF-8 application bytes, excluding setup.
const {once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const WS=require('ws');
const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'watch-bench-'));
process.env.WATCH_DB=path.join(tmp,'state.sqlite');
const {server,wss,database,roomManager}=require('../server/index');
const peers=[];
async function connect() {
    const socket=new WS('ws://127.0.0.1:'+server.address().port);
    peers.push(socket);
    const messages=[];
    socket.on('message',raw=>messages.push({data:JSON.parse(raw),at:performance.now(),bytes:raw.length}));
    async function take(type) {
        for(let n=0;n<500;n++){
            const i=messages.findIndex(m=>m.data.type===type);
            if(i>=0)return messages.splice(i,1)[0].data;
            await delay(10);
        }
        throw Error('Missing '+type);
    }
    const send=d=>socket.send(JSON.stringify(d));
    const {clientId}=await take('WELCOME');
    return {socket,clientId,messages,take,send};
}
async function run(enabled) {
    roomManager.compactor.enabled=enabled;
    const roomId=enabled?'mode1':'mode0';
    const [a,b]=await Promise.all([connect(),connect()]);
    a.send({type:'CREATE_ROOM',roomId});
    const {inviteToken}=await a.take('JOINED_ROOM');
    b.send({type:'JOIN_ROOM',roomId,inviteToken});
    await b.take('JOINED_ROOM');
    a.send({version:1,messageId:'media',roomId,type:'MEDIA_ACTIVE',
        payload:{mediaId:'fixture',digest:'a'.repeat(64),sequence:1,hostEpoch:1}});
    await a.take('COMMITTED');
    const ws=roomManager.rooms.get(roomId).peers.get(a.clientId).ws;
    assert.ok(Number.isFinite(ws.rtt));
    const writes=database.writes;
    const times=new Map();
    let ingress=0;
    for(let sequence=1;sequence<=60;sequence++){
        const frame=JSON.stringify({version:1,messageId:'m'+sequence,roomId,type:'PEER_PROGRESS',
            payload:{mediaId:'fixture',sequence,chunks:sequence,bufferedMs:sequence*50}});
        ingress+=Buffer.byteLength(frame);
        times.set(sequence,performance.now());
        a.socket.send(frame);
        await delay(50);
    }
    for(let i=0;i<400 && !b.messages.some(m=>m.data.sequence===60);i++)await delay(10);
    const records=p=>p.messages.filter(m=>m.data.type==='PEER_PROGRESS');
    const output=[...records(a),...records(b)];
    const latency=records(b).map(m=>m.at-times.get(m.data.sequence)).sort((x,y)=>x-y);
    const bytes=output.reduce((sum,m)=>sum+m.bytes,0);
    const rows=database.writes-writes;
    assert.equal(records(b).at(-1).data.sequence,60);
    assert.equal(rows,latency.length);
    assert.equal(output.length,2*rows);
    assert.ok(enabled?rows<60:rows===60);
    const pct=p=>+latency[Math.ceil(p*latency.length)-1].toFixed(3);
    console.log(JSON.stringify({enabled,rttMs:+ws.rtt.toFixed(3),inputs:60,ingress,
        outputs:output.length,egress:bytes,totalMessages:60+output.length,totalBytes:ingress+bytes,
        writes:rows,p50Ms:pct(.5),p95Ms:pct(.95)}));
    for(const p of [b,a]){p.send({type:'LEAVE_ROOM'});await p.take('LEFT_ROOM');p.socket.close()}
}
async function main(){
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    await run(false);
    await run(true);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>{
    for(const peer of peers)peer.terminate();
    wss.close(()=>fs.rmSync(tmp,{recursive:true,force:true}));
    server.close();
});
