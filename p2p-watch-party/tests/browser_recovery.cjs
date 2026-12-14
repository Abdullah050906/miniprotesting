const {tab,tabs,errors,delay}=require('./browser_rooms.cjs');
const path=require('path');
const assert=require('node:assert/strict');
const [origin,hd,gd]=process.argv.slice(2);
async function main(){
 const room='probe-'+Date.now(),h=await tab(),g=await tab('/',origin,gd);
 await h.join(room,'Source','host');
 const late=process.env.TEST_LATE==='1';
 if(!late)await g.join(room,'Viewer','guest');
 await g.read(`(async()=>{
    const {ChunkStore}=await import('/js/chunk-store.js');
    const {SyncController}=await import('/js/sync-controller.js');
    const add=ChunkStore.prototype.add,accept=SyncController.prototype.accept,send=RTCDataChannel.prototype.send;
    const m=window.m={pieces:0,accepted:0,blocked:0,frames:0,reads:0};
    window.hold=${!late};
    ChunkStore.prototype.add=function(...args){m.pieces++;return add.apply(this,args)};
    SyncController.prototype.accept=function(...args){
        const ok=accept.apply(this,args);if(ok){m.accepted++;m.host=args[0].position}return ok;
    };
    RTCDataChannel.prototype.send=function(d){
        if(hold&&typeof d==='string'&&d.includes('REQUEST_CHUNK')&&JSON.parse(d).index>=32){m.blocked++;return}
        return send.call(this,d);
    };
    localVideo.requestVideoFrameCallback(function frame(){if(!m.frames){m.first=Date.now();m.initial=m.pieces}m.frames++;localVideo.requestVideoFrameCallback(frame)});
    navigator.serviceWorker.addEventListener('message',e=>{if(e.data?.type==='STREAM_READ'&&e.data.playback){m.reads++;m.index=e.data.index}});
    window.sample=()=>({...m,t:localVideo.currentTime,rate:localVideo.playbackRate,paused:localVideo.paused,ready:localVideo.readyState,
        status:telemetryState.textContent,detail:playerStatus.textContent,error:localVideo.error?.code});
 })()`);
 const {root}=await h.call('DOM.getDocument');
 const {nodeId}=await h.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
 const file=path.join(process.env.MP4_FIXTURES,late?'1000.mp4':'watch-48.mp4');
 await h.call('DOM.setFileInputFiles',{nodeId,files:[file]});
 for(let i=0;i<800&&!(await h.read('localVideo.readyState>=3'));i++)await delay(100);
 await h.read('localVideo.play().then(()=>true)',true);
 if(late)await delay(5000);
 const start=Date.now();
 if(late)await g.join(room,'Viewer','guest');
 let next=0,unblocked=false,blockedAt,restored;
 while(Date.now()-start<(late?30000:54000)){
    const x=await g.read('sample()'),elapsed=Date.now()-start;
    if(!late && !unblocked && !x.command && x.ready<3 && x.frames>20 && x.pieces===32)blockedAt=x;
    if(unblocked && !restored && x.frames>blockedAt.frames+5 && x.t>30 && !x.paused)restored=elapsed;
    if(elapsed>=next){
        console.log(JSON.stringify({elapsed,...x,first:x.first-start})); next+=late?1000:4000;
    }
    if(late&&x.frames>60&&!x.paused&&Math.abs(x.host-x.t)<0.3)break;
    if(!late && process.env.TEST_FAILED_SEEK && !unblocked && elapsed>21000 && !x.command){
        assert.equal(x.error,2);
        assert.match(x.detail,/verified chunk 32/);
        await g.read('m.command=true');
        await h.read('localVideo.currentTime=32');
    }
    if(!late && process.env.TEST_MANUAL && !unblocked && elapsed>20000 && !x.clicked){
        await g.read(`m.clicked=true;window.beforeRetry=localVideo.currentSrc;
            void 0`);
        await g.click('retryPlayback');
        assert.equal(await g.read('localVideo.currentSrc===beforeRetry'),true);
    }
    if(!late&&!unblocked&&elapsed>30000){
        if(process.env.TEST_FAILED_SEEK) assert.ok(x.command && x.index>100,JSON.stringify(x));
        await g.read('hold=false');unblocked=true}
    await delay(200);
 }
 const last=await g.read('sample()');
 if(late){
    assert.ok(last.frames>60 && !last.paused && Math.abs(last.host-last.t)<.3);
 } else {
    assert.ok(blockedAt && blockedAt.blocked>0 && blockedAt.accepted>30);
    assert.match(blockedAt.detail,/verified chunk 32/);
    if(process.env.TEST_MANUAL) {
        assert.ok(last.clicked);
        assert.equal(await g.read("localVideo.currentSrc!==beforeRetry"),true);
    }
    assert.ok(restored && last.t>47 && last.frames>blockedAt.frames+20);
    console.log('Recovery observed at',restored,'ms');
 }
 assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{for(const t of tabs)await t.close()})
