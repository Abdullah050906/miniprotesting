// Three independent processes. Join after a seed has demoted the movie header.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {tab,tabs,waitFor,delay,errors}=require('./browser_rooms.cjs');
const [origin,...profiles]=process.argv.slice(2);
const file=path.join(process.env.MP4_FIXTURES,'100.mp4');
const size=fs.statSync(file).size;
async function observe(){
    const {ChunkStore}=await import('/js/chunk-store.js');
    const {PieceCache}=await import('/js/piece-cache.js');
    const add=ChunkStore.prototype.add,read=PieceCache.prototype.read;
    const m=window.metrics={frames:0,rx:0,tx:0,coldReads:0,header:0};
    ChunkStore.prototype.add=function(i,b){
        m.rx+=b.byteLength;
        window.store=this;
        return add.apply(this,arguments);
    };
    PieceCache.prototype.read=function(i){
        if(!i)m.coldReads++;
        const result=read.apply(this,arguments);
        if (!window.slowDisk) return result;
        m.delayed=(m.delayed||0)+1;
        return result.then(async bytes=>{
            await new Promise(resolve=>setTimeout(resolve,160));
            return bytes;
        });
    };
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data){
        if(data instanceof ArrayBuffer && this.label==='bulk-stream'){
            const index=new DataView(data).getUint32(40);
            // Simulate losing just the original source for the entry range.
            if(window.withhold && index===0)return;
            if(index===0)m.header+=data.byteLength-48;
            m.tx+=data.byteLength-48;
        }
        return send.call(this,data);
    };
    localVideo.requestVideoFrameCallback(function frame(){
        if(!m.frames)m.initial=m.rx;
        m.frames++;localVideo.requestVideoFrameCallback(frame);
    });
}

async function complete(page){
    for(let n=0;n<1200;n++){
        if(await page.read('metrics.rx==='+size+' && !store.writing.size'))return;
        await delay(100);
    }
    assert.fail('Transfer timed out');
}
async function main(){
    const room='storage'+Date.now();
    assert.equal(new Set(profiles).size,3);
    const [h,s,g]=await Promise.all(profiles.map(debug=>tab('/',origin,debug)));
    for(const page of [h,s,g])await page.read('('+observe+')()');
    await h.join(room,'Host','host');await s.join(room,'Seed','guest');
    const {root}=await h.call('DOM.getDocument');
    const {nodeId}=await h.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    const start=Date.now();
    await h.call('DOM.setFileInputFiles',{nodeId,files:[file]});
    await waitFor(()=>h.read('localVideo.readyState>=3'));
    await h.read('hostPlayback.click()',true);
    await complete(s);
    assert.ok(await s.read('store.cold.has(0) && store.chunks.size<=512'));
    await h.read('window.withhold=true');
    const late=Date.now();
    await g.join(room,'Late','guest');
    await waitFor(()=>g.read('metrics.frames>10 && !localVideo.paused'));
    await complete(g);
    const ms=Date.now()-start;
    const samples=await Promise.all([h,s,g].map(page=>page.read('metrics')));
    console.log({ms,lateMs:Date.now()-late,samples});
    assert.equal(samples[1].header,65536);
    assert.ok(samples[1].coldReads>0 && samples[2].initial<size);
    assert.ok(samples.every(m=>m.frames>10));
    const fd=fs.openSync(file,'r');
    try {
        for(const page of [s,g]){
            const actual=await page.read(`fetch(localVideo.currentSrc,{headers:{Range:'bytes=0-65535'}})
                .then(r=>r.arrayBuffer()).then(async b=>(await import('/js/binary-transfer.js')).sha256(b))`);
            const data=Buffer.alloc(65536);
            fs.readSync(fd,data,0,65536,0);
            assert.equal(actual,createHash('sha256').update(data).digest('hex'));
        }
    } finally {fs.closeSync(fd)}
    // A fresh URL eliminates any media-element cache hit. Force cold reads
    // with 160 ms of additional latency against a ~91 ms piece interval.
    await h.read('window.withhold=false; localVideo.currentTime=2');
    await waitFor(()=>s.read('!localVideo.seeking && localVideo.currentTime<8'));
    await s.read('window.slowDisk=true; window.beforeSlow=metrics.frames; retryPlayback.click()');
    await waitFor(()=>s.read('metrics.delayed>=110 && metrics.frames>beforeSlow+140 && !localVideo.paused'));
    console.log('Delayed cold reads and frames',await s.read('[metrics.delayed,metrics.frames-beforeSlow,localVideo.currentTime]'));
    const previous=await s.read('store.cache.name');
    await h.call('DOM.setFileInputFiles',{nodeId,files:[path.join(process.env.MP4_FIXTURES,'watch-2.mp4')]});
    await waitFor(()=>s.read('localVideo.duration<3 && localVideo.readyState>=3'));
    await waitFor(()=>s.read('indexedDB.databases().then(list=>!list.some(d=>d.name==='+JSON.stringify(previous)+'))'));
    assert.deepEqual(errors,[]);
    console.log('Cold seeding, range integrity and media cleanup passed');
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{for(const p of tabs)await p.close()});
