// Real Chrome processes. Observe the application's verified store and RTC sends.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {tab,tabs,errors,waitFor,delay}=require('./browser_rooms.cjs');
const [origin,...profiles]=process.argv.slice(2);
const file=path.join(process.env.MP4_FIXTURES,'watch-48.mp4');
const source=fs.readFileSync(file);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

async function observe(total,header){
    const {ChunkStore}=await import('/js/chunk-store.js');
    const add=ChunkStore.prototype.add;
    const m=window.metrics={sent:0,frames:0,stalls:0,duplicates:0,blocked:0};
    ChunkStore.prototype.add=function(...args){
        window.store=this;
        const result=add.apply(this,args);
        if(this.size===total && !m.done)m.done=Date.now();
        return result;
    };
    let playing=false,waiting=false;
    localVideo.addEventListener('playing',()=>{playing=true;waiting=false});
    localVideo.addEventListener('waiting',()=>{
        if(playing && !waiting && !localVideo.seeking && !localVideo.paused){
            waiting=true;
            m.stalls++;
        }
    });
    localVideo.requestVideoFrameCallback(function frame(_,info){
        m.frames++;
        m.time=info.mediaTime;
        localVideo.requestVideoFrameCallback(frame);
    });
    window.hold=new Set();
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data){
        if(typeof data==='string' && data.includes('"REQUEST_CHUNK"')){
            const req=JSON.parse(data);
            if(window.dropOnce && req.index===40){
                if(!window.droppedChannel){window.droppedChannel=this;return}
                m.alternate=this!==window.droppedChannel;
            }
            if(hold.has(req.index)){m.blocked++;return}
            if(!m.duplicates){send.call(this,data);m.duplicates++}
        }
        send.call(this,data);
        if(typeof data!=='string')m.sent+=data.byteLength-header;
    };
}
async function select(host){
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[file]});
}
async function verify(p,isHost,total,chunkSize){
    const parts=[];
    for(let i=0;i<total;i+=8){
        const bytes=await p.read(`(async()=>{
            const blob=${isHost?'videoFilePicker.files[0].slice('+i*chunkSize+','+(i+8)*chunkSize+')':
                'new Blob(Array.from({length:'+Math.min(8,total-i)+'},(_,n)=>store.get('+i+'+n)))'};
            const reader=new FileReader();
            return new Promise((resolve,reject)=>{
                reader.onload=()=>resolve(reader.result.split(',')[1]);
                reader.onerror=reject;
                reader.readAsDataURL(blob);
            });
        })()`);
        parts.push(Buffer.from(bytes,'base64'));
    }
    const bytes=Buffer.concat(parts);
    assert.ok(source.equals(bytes));
    assert.equal(digest(bytes),digest(source));
}
async function run(count,loss=false){
    const {HEADER,CHUNK_SIZE}=await import('../public/js/binary-transfer.js');
    const total=Math.ceil(source.length/CHUNK_SIZE);
    const room='swarm-'+Date.now();
    const peers=[],starts=[];
    async function join(i){
        const p=await tab('/',origin,profiles[i]);
        peers[i]=p;
        await p.read('('+observe+')('+total+','+HEADER+')');
        if(!loss && i===2)await p.read('window.dropOnce=true');
        if(loss && i)await p.read(i===1?'hold.add(60)':'hold.add(60);hold.add(40)');
        starts[i]=Date.now();
        await p.join(room,'Peer'+i,i?'guest':'host');
        return p;
    }
    const h=await join(0);
    const together=!loss && process.env.TEST_SIMULTANEOUS;
    const first=together ? (await Promise.all(Array.from({length:count-1},(_,i)=>join(i+1))))[0] : await join(1);
    if(loss)await join(2);
    const start=starts[1]=Date.now();
    if (together) starts.fill(start,1);
    await select(h);
    if(loss){
        const last=peers[2];
        await waitFor(()=>first.read('window.store?.size==='+ (total-1)));
        await waitFor(()=>last.read('window.store?.size==='+ (total-2)));
        await h.click('leaveRoomBtn');
        await waitFor(()=>last.read("roomDisplay.textContent.includes('No active host')"));
        await last.read('hold.clear()');
        await waitFor(()=>last.read('store.has(40)'));
        for(const p of [first,last]){
            await waitFor(()=>p.read("localVideo.paused && swarmStatsText.textContent.includes('1 unavailable')"));
            assert.equal(await p.read('store.has(60)'),false);
        }
        await first.click('leaveRoomBtn');
        await waitFor(async()=>!(await last.rows()).length);
        console.log('Host loss: recovered 40 from guest, 60 unavailable, no authority');
    }else{
        await waitFor(()=>first.read('localVideo.readyState>=3'));
        await h.read('hostPlayback.click()',true);
        await waitFor(()=>first.read('localVideo.currentTime>2 && !localVideo.paused'));
        if (!together) await Promise.all(Array.from({length:count-2},(_,i)=>join(i+2)));
        const read=expr=>Promise.all(peers.map(p=>p.read(expr)));
        await waitFor(async()=>{
            const times=await read('localVideo.paused ? -1 : localVideo.currentTime');
            return Math.min(...times)>0 && Math.max(...times)-Math.min(...times)<1;
        });
        const before=await read('metrics');
        await delay(2000);
        await waitFor(async()=>(await read('metrics.done || 0')).slice(1).every(Boolean));
        const after=await read('metrics');
        const host=after[0].sent,guest=after.slice(1).reduce((s,m)=>s+m.sent,0);
        const extra=host+guest-source.length*(count-1);
        const frames=after.map((m,i)=>m.frames-before[i].frames);
        const elapsed=Math.max(...after.slice(1).map(m=>m.done))-start;
        console.log({count,host,guest,roomMBps:after.map((m,i)=>[m.sent/elapsed/1000,i?source.length/elapsed/1000:0]),senders:after.map(m=>m.sent),extra,frames,stalls:after.map(m=>m.stalls),
            guestMs:after.slice(1).map((m,i)=>m.done-starts[i+1]),
            elapsedMs:Math.max(...after.slice(1).map(m=>m.done))-start});
        assert.ok(guest>0 && extra>=0);
        assert.equal(after[2].alternate,true);
        assert.ok(after.slice(1).every(m=>m.duplicates===1));
        assert.ok(frames.every(n=>n>5) && after.every((m,i)=>m.time>before[i].time+0.5));
        await Promise.all(peers.map((p,i)=>verify(p,i===0,total,CHUNK_SIZE)));
        console.log('All byte comparisons passed',digest(source));
    }
    for(const p of peers)await p.close();
}
async function disconnectSeeder(){
    const {HEADER,CHUNK_SIZE}=await import('../public/js/binary-transfer.js');
    const total=Math.ceil(source.length/CHUNK_SIZE);
    const room='departure-'+Date.now();
    const [h,s,g]=await Promise.all(profiles.slice(0,3).map(debug=>tab('/',origin,debug)));
    for(const p of [h,s,g])await p.read('('+observe+')('+total+','+HEADER+')');
    await h.join(room,'Source','host');
    await s.join(room,'Seeder','guest');
    await select(h);
    await waitFor(()=>s.read('metrics.done>0'));
    await h.read('hostPlayback.click()',true);
    // Hold one response on the seed after it has already sent real data.
    await s.read(`window.original=RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send=function(data){
            if(typeof data!=='string' && metrics.sent>65536 && new DataView(data).getUint32(40)>30){
                window.lostIndex??=new DataView(data).getUint32(40);
                if(new DataView(data).getUint32(40)===lostIndex)return;
            }
            return original.call(this,data);
        }`);
    await g.join(room,'Receiver','guest');
    await waitFor(()=>s.read('window.lostIndex!==undefined'));
    const lost=await s.read('lostIndex');
    await waitFor(()=>g.read('metrics.frames>2 && !localVideo.paused'));
    assert.equal(await g.read('store.has('+lost+')'),false);
    await s.click('leaveRoomBtn');
    await waitFor(()=>g.read('metrics.done>0'));
    await verify(g,false,total,CHUNK_SIZE);
    const before=await g.read('metrics.frames');
    await waitFor(()=>g.read('metrics.frames>'+before+'+5'));
    console.log('Guest seeder departure, recovered index',lost,'verified all bytes');
    for(const p of [h,s,g])await p.close();
}
async function main(){
    assert.equal(new Set(profiles).size,4);
    await run(3);
    await run(4);
    await run(3,true);
    await disconnectSeeder();
    assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e,errors.slice(0,2));process.exitCode=1}).finally(async()=>{for(const p of tabs)await p.close()});
