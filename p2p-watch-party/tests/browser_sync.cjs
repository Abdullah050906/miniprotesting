const assert = require('node:assert/strict');
const {tab,tabs,errors,waitFor,delay} = require('./browser_rooms.cjs');
const [origin,hostDebug,guestDebug]=process.argv.slice(2);
const fixture=require('node:path').join(process.env.MP4_FIXTURES || require('node:os').tmpdir(),'watch-48.mp4');
const sample = `({at:performance.timeOrigin+performance.now(),position:localVideo.currentTime,
    rate:localVideo.playbackRate,ready:localVideo.readyState,paused:localVideo.paused,
    seeking:localVideo.seeking,seeks:Number(telemetrySeeks.textContent),
    frames:localVideo.getVideoPlaybackQuality().totalVideoFrames})`;
const results=[];
async function main() {
    const host=await tab(), guest=await tab('/',origin,guestDebug);
    const room='sync-'+Date.now();
    await host.join(room,'Host','host');
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[fixture]});
    await waitFor(()=>host.read('localVideo.readyState>=3'));
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>host.read('localVideo.currentTime>2'));
    await guest.join(room,'Guest','guest');
    await waitFor(()=>guest.read('!localVideo.paused && localVideo.currentTime>2 && localVideo.readyState>=3'));
    await waitFor(()=>guest.read("swarmStatsText.textContent.includes('(100%)')"));
    await delay(3100);
    async function pair() {
        const [h,g]=await Promise.all([host.read(sample),guest.read(sample)]);
        const drift=(g.position-h.position)*1000-(g.at-h.at)*h.rate;
        return {h,g,drift};
    }
    await waitFor(async()=>Math.abs((await pair()).drift)<40);
    const initial=await pair();
    console.log('Late join',initial);
    assert.ok(Math.abs(initial.drift)<150);
    for(const injection of [0.45,-0.45,1.5]) {
        const before=await guest.read(sample);
        assert.ok(!before.paused && before.ready>=3);
        const start=await guest.read('localVideo.currentTime+=('+injection+');performance.timeOrigin+performance.now()');
        const samples=[];
        let stable=0, convergence;
        while(true) {
            await delay(100);
            const row=await pair();
            samples.push(row);
            const {h,g,drift}=row;
            assert.ok(g.rate>=0.92 && g.rate<=1.08);
            if(g.at-start>18000) break;
            if (!g.seeking && !h.seeking && g.ready>=3 && h.ready>=3 &&
                !h.paused && !g.paused && Math.abs(drift)<50 && Math.abs(g.at-h.at)<30) {
                if (!stable) convergence=g.at-start;
                if (++stable===10) break;
            } else stable=0;
        }
        const last=samples.at(-1).g;
        const absolute=samples.slice(-10).map(r=>Math.abs(r.drift)).sort((a,b)=>a-b);
        const summary={injectedMs:injection*1000,firstDriftMs:samples[0].drift,
            convergenceMs:stable===10?convergence:null, samples:samples.length,
            finalMedianAbsMs:(absolute[4]+absolute[5])/2,finalMaxAbsMs:absolute.at(-1),
            correctiveSeeks:last.seeks-before.seeks,frames:last.frames-before.frames};
        results.push({start,summary,samples});
        console.log(summary);
        assert.equal(stable,10);
        if (Math.abs(injection)<1)
            assert.ok(samples.some(({g})=>injection>0?g.rate<1:g.rate>1));
        assert.ok(summary.frames>0);
        assert.equal(summary.correctiveSeeks,Math.abs(injection)>1?1:0);
    }
    // Suppress every unreliable beacon while exercising critical transitions.
    await host.read(`window.nativeSend=RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send=function(data){
            if(this.label==='sync-stream')return;
            if(this.label==='control-stream')window.orderedControls=this.ordered && this.maxRetransmits===null;
            return nativeSend.call(this,data);
        }`);
    await host.read('localVideo.pause()');
    await waitFor(()=>guest.read('localVideo.paused'));
    await host.read('localVideo.currentTime=8');
    await waitFor(()=>guest.read('localVideo.paused && Math.abs(localVideo.currentTime-8)<0.04'));
    await host.read('localVideo.play()',true);
    await waitFor(()=>guest.read('!localVideo.paused && localVideo.currentTime>8.2'));
    assert.equal(await host.read('orderedControls'),true);
    await host.click('leaveRoomBtn');
    await waitFor(()=>guest.read("localVideo.paused && roomDisplay.textContent.includes('No active host')"));
    assert.deepEqual(errors,[]);
    console.log('Pause, seek, resume and loss of authority passed');
}
main().catch(async error=>{
    console.error(error,errors.slice(0,2));
    process.exitCode=1;
    for (const p of tabs) console.log(await p.read('window.localVideo ? ['+sample+',telemetryState.textContent,playerStatus.textContent,swarmStatsText.textContent] : document.title'));
}).finally(async()=>{
    if (process.env.SYNC_RESULTS) require('node:fs').writeFileSync(process.env.SYNC_RESULTS,JSON.stringify(results));
    for(const p of tabs) await p.close();
});
