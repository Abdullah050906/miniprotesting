const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {tab,tabs,errors,delay,waitFor}=require('./browser_rooms.cjs');
const [origin,,debug]=process.argv.slice(2);
const out=process.env.SOAK_RESULT || path.join(__dirname,'../../docs/PLAYBACK_SOAK.csv');
const snapshot=`[performance.timeOrigin+performance.now(),localVideo.currentTime,
    localVideo.getVideoPlaybackQuality().totalVideoFrames,localVideo.playbackRate,localVideo.readyState,
    Number(telemetrySeeks.textContent),Number(localVideo.paused)]`;
async function main(){
    const host=await tab(), guest=await tab('/',origin,debug);
    const room='soak-'+Date.now();
    await host.join(room,'Source','host');
    await guest.join(room,'Receiver','guest');
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[path.join(process.env.MP4_FIXTURES,'watch-soak.mp4')]});
    await waitFor(()=>guest.read('localVideo.readyState>=3'));
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>guest.read('localVideo.currentTime>4 && !localVideo.paused'));
    const start=performance.now(), values=[];
    fs.writeFileSync(out,'elapsed_ms,host_s,guest_s,host_frames,guest_frames,guest_rate,host_ready,guest_ready,corrective_seeks,sample_gap_ms,absolute_ms,host_paused,guest_paused\n');
    let logAt=0,prev;
    while(true){
        const [h,g]=await Promise.all([host.read(snapshot),guest.read(snapshot)]);
        const elapsed=Math.round(performance.now()-start),gap=g[0]-h[0];
        const drift=Math.abs((g[1]-h[1])*1000-gap*h[3]);
        values.push(drift);
        fs.appendFileSync(out,[elapsed,h[1],g[1],h[2],g[2],g[3],h[4],g[4],g[5],gap.toFixed(3),drift.toFixed(3),h[6],g[6]].join(',')+'\n');
        if(elapsed>=logAt){
            console.log(elapsed,'ms',h[1],g[1],drift,'ms drift',g[5],'seeks');
            logAt+=60000;
        }
        assert.ok(g[3]>=0.92 && g[3]<=1.08);
        if(prev) assert.ok(elapsed-prev<10000,'sampling interrupted');
        prev=elapsed;
        if(elapsed>=1800000){
            assert.ok(h[1]>1795 && g[1]>1795 && h[2]>40000 && g[2]>40000);
            break;
        }
        await delay(1000);
    }
    values.sort((a,b)=>a-b);
    const median=values[Math.floor(values.length/2)],p95=values[Math.ceil(values.length*.95)-1];
    console.log({samples:values.length,median,p95});
    assert.ok(median<100 && p95<300);
    assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e,errors.slice(0,2));process.exitCode=1}).finally(async()=>{for(const p of tabs)await p.close()});
