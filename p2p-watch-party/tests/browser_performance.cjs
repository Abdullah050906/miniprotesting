const {tab,tabs,delay,errors}=require('./browser_rooms.cjs');
const fs=require('fs'),path=require('path');
const [origin,hd,gd,mb,hpid,gpid]=process.argv.slice(2);
const file=path.join(process.env.MP4_FIXTURES,mb+'.mp4'),size=fs.statSync(file).size;
const out=path.join(process.env.MP4_FIXTURES,mb+'.jsonl');
const log=o=>fs.appendFileSync(out,JSON.stringify(o)+'\n');
async function setup(size) {
 const {ChunkStore}=await import('/js/chunk-store.js');
 const {BulkQueue}=await import('/js/binary-transfer.js');
 const m=window.audit={frames:0,rx:0,tx:0,queue:0,dc:0,pending:0,requests:0,stalls:0,stallMs:0,rateMin:1,rateMax:1};
 const add=ChunkStore.prototype.add,send=RTCDataChannel.prototype.send,enqueue=BulkQueue.prototype.enqueue;
 const waiting=new Set();
 ChunkStore.prototype.add=function(i,buf){
   waiting.delete(i);m.rx+=buf.byteLength;m.firstChunk??=Date.now();
   if(m.rx===size)m.complete=Date.now();
   return add.apply(this,arguments);
 };
 BulkQueue.prototype.enqueue=function(){
   const ok=enqueue.apply(this,arguments);
   m.queue=Math.max(m.queue,this.bytes);return ok;
 };
 RTCDataChannel.prototype.send=function(data){
   send.call(this,data);
   if(this.label!=='bulk-stream')return;
   m.dc=Math.max(m.dc,this.bufferedAmount);
   if(typeof data!=='string')m.tx+=data.byteLength-48;
   else if(data.includes('REQUEST_CHUNK')){
      m.requests++;waiting.add(JSON.parse(data).index);m.pending=Math.max(m.pending,waiting.size);
   }else if(data.includes('METADATA'))m.metadata??=Date.now();
 };
 localVideo.requestVideoFrameCallback(function frame(_,info){
   if(!m.frames){m.first=Date.now();m.initial=m.rx}
   m.frames++;m.frameTime=info.mediaTime;localVideo.requestVideoFrameCallback(frame);
 });
 localVideo.addEventListener('playing',()=>{
   m.playing??=Date.now();if(m.wait){m.stallMs+=Date.now()-m.wait;m.wait=0}
 });
 localVideo.addEventListener('waiting',()=>{
   if(m.playing&&!localVideo.seeking&&!localVideo.paused&&!m.wait){m.wait=Date.now();m.stalls++}
 });
 localVideo.addEventListener('ratechange',()=>{
    m.rateMin=Math.min(m.rateMin,localVideo.playbackRate);m.rateMax=Math.max(m.rateMax,localVideo.playbackRate);
 });
 window.sample=()=>({...m,at:performance.timeOrigin+performance.now(),pos:localVideo.currentTime,
    rate:localVideo.playbackRate,ready:localVideo.readyState,paused:localVideo.paused,seeking:localVideo.seeking,
    status:telemetryState.textContent,seeks:telemetrySeeks.textContent,detail:playerStatus.textContent});
}
async function main(){
 const h=await tab(),g=await tab('/',origin,gd),room='audit'+Date.now();
 await h.join(room,'Host','host');await g.join(room,'Guest','guest');
 await Promise.all([h,g].map(p=>p.read('('+setup+')('+size+')')));
 const {root}=await h.call('DOM.getDocument');
 const {nodeId}=await h.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
 const start=Date.now();
 fs.writeFileSync(out,'');
 log({start,size,hpid,gpid});
 await h.call('DOM.setFileInputFiles',{nodeId,files:[file]});
 let play=0,inject=0,stable=0,converged=0,logAt=0,mem=0;
 while(true){
  const [a,b]=await Promise.all([h.read('sample()'),g.read('sample()')]);
  const ms=Date.now()-start;
  if(!play&&a.ready>=3){await h.read('localVideo.play().then(()=>true)',true);play=Date.now()}
  const drift=(b.pos-a.pos)*1000-(b.at-a.at)*a.rate;
  if(!inject&&b.pos>7&&!b.paused&&Math.abs(drift)<60){
    await g.read('localVideo.currentTime+=0.45');inject=Date.now();
  }else if(inject&&!converged){
    if(Math.abs(drift)<50&&!b.seeking&&!b.paused&&b.ready>=3)stable++;else stable=0;
    if(stable===10)converged=Date.now();
  }
  if(ms>=mem){
    const heaps=await Promise.all([h,g].map(p=>p.call('Runtime.getHeapUsage')));
    log({ms,heaps});mem=ms+2000;
  }
  log({ms,play,inject,converged,drift,a,b});
  if(ms>=logAt){console.log(mb,ms,a.pos,b.pos,b.frames,b.rx,b.status,converged);logAt+=60000}
  if(b.playing && Date.now()-b.playing>=(mb==='1000'?1201000:60000) && b.complete)break;
  if(ms>(mb==='1000'?1550000:300000))throw Error('time limit');
  await delay(!play||inject&&!converged&&Date.now()-inject<20000?100:1000);
 }
 const last=await g.read('sample()');
 const assert=require('node:assert/strict');
 assert.ok(last.initial<size && last.rx===size && last.complete && converged);
 assert.ok(last.frames>100 && last.rateMin<1 && last.rateMin>=.92 && last.rateMax<=1.08);
 assert.deepEqual(errors,[]);
 const route=await g.read('peerTableBody.rows[0].cells[1].textContent');
 console.log('done',mb,errors.length,route);
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{for(const p of tabs)await p.close()})
