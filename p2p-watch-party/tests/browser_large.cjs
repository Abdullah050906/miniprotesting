// Run with tests/run_binary.cjs --large and an MP4_FIXTURES directory.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {tab,tabs,errors,waitFor,delay}=require('./browser_rooms.cjs');
const [origin,,debug]=process.argv.slice(2);
const filename=path.join(process.env.MP4_FIXTURES,'watch-large.mp4');
const count=Math.ceil(fs.statSync(filename).size/65536);
const state=`({pieces:window.store?.size||0,frames:localVideo.getVideoPlaybackQuality().totalVideoFrames,
    pos:+localVideo.currentTime.toFixed(2),seeking:localVideo.seeking,ready:localVideo.readyState,
    paused:localVideo.paused,status:playerStatus.textContent,progress:swarmStatsText.textContent,
    seeded:Array.from(peerTableBody.rows).reduce((n,r)=>n+Number(r.cells[4]?.textContent||0),0)})`;
async function main(){
    const room='large-'+Date.now(),host=await tab(),guests=[];
    await host.join(room,'Source','host');
    for(const ms of [0,25,65,125]){
        const p=await tab('/',origin,debug);
        guests.push(p);
        await p.read(`(async()=>{
            const {ChunkStore}=await import('/js/chunk-store.js');
            const add=ChunkStore.prototype.add;
            ChunkStore.prototype.add=function(...args){window.store=this;return add.apply(this,args)};
            const send=RTCDataChannel.prototype.send;
            RTCDataChannel.prototype.send=function(data){
                if(${ms} && this.label==='bulk-stream' && typeof data==='string' && JSON.parse(data).type==='REQUEST_CHUNK'){
                    setTimeout(()=>{if(this.readyState==='open')send.call(this,data)},${ms});
                    return;
                }
                return send.call(this,data);
            };
        })()`);
        await p.join(room,'delay-'+ms,'guest');
    }
    await Promise.all(tabs.map(p=>waitFor(async()=> (await p.rows()).length===4)));
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[filename]});
    await waitFor(()=>host.read('localVideo.readyState>=3'));
    const start=Date.now();
    await host.read('hostPlayback.click()',true);
    const first=[],done=[],after=[];
    let jumped=false;
    for(let i=0;i<300;i++){
        const rows=await Promise.all(guests.map(g=>g.read(state)));
        const elapsed=(Date.now()-start)/1000;
        if(i%10===0)console.log(elapsed,rows.map(r=>[r.pieces,r.pos,r.frames,r.seeded]));
        for(const [n,r] of rows.entries()){
            if(!first[n] && !r.paused && r.frames>5 && r.pos>0){
                assert.ok(r.pieces<count);
                first[n]={elapsed,pieces:r.pieces,frames:r.frames};
            }
            if(jumped && !r.seeking && !r.paused && r.pos>=92 && !after[n]) after[n]=elapsed;
            if(!done[n] && r.pieces===count)done[n]=elapsed;
        }
        if(!jumped && first.filter(Boolean).length===4){
            console.log('Early playback',first);
            await host.read('localVideo.currentTime=90');
            jumped=true;
        }
        if(done.filter(Boolean).length===4 && after.filter(Boolean).length===4){
            console.log('Resumed by',after,'completed by',done,'chunks',count,'seeded',rows.map(r=>r.seeded));
            assert.ok(rows.every(r=>r.seeded>0));
            assert.deepEqual(errors,[]);
            return;
        }
        await delay(1000);
    }
    throw Error('Timed out during large-file playback or completion');
}
main().catch(async e=>{
    console.error(e,errors.slice(0,2));
    for(const p of tabs) console.log(await p.read(state));
    process.exitCode=1;
}).finally(async()=>{for(const p of tabs)await p.close()});
