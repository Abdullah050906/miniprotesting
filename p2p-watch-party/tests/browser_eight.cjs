const assert = require('node:assert/strict');
const {tab,tabs,errors,waitFor,delay} = require('./browser_rooms.cjs');
const [origin,hostDebug,guestDebug] = process.argv.slice(2);

async function main() {
    const room = 'eight-' + Date.now();
    const host = await tab();
    await host.join(room,'Host','host');
    const guests = [];
    for (let i=1;i<=7;i++) {
        const page = await tab('/',origin,guestDebug);
        await page.join(room,'Guest'+i,'guest');
        guests.push(page);
    }
    await Promise.all(tabs.map(p=>waitFor(async()=> (await p.rows()).length===7)));
    console.log('All eight admitted');
    await guests[6].read(`(() => {
        window.attempts = 0;
        const send = RTCDataChannel.prototype.send;
        RTCDataChannel.prototype.send = function(data) {
            if (this.label === 'bulk-stream' && typeof data === 'string') {
                const m=JSON.parse(data);
                if (m.type==='REQUEST_CHUNK' && m.index===0 && ++attempts <= 5) return;
            }
            return send.call(this,data);
        };
    })()`);
    await host.call('Page.bringToFront');
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    const file=require('node:path').join(process.env.MP4_FIXTURES || require('node:os').tmpdir(),'watch-48.mp4');
    await host.call('DOM.setFileInputFiles',{nodeId,files:[file]});
    const ready = "localVideo.readyState>=3 && swarmStatsText.textContent.includes('(100%)')";
    for (let i=0;i<100;i++) {
        if ((await Promise.all(guests.map(p=>p.read(ready)))).every(Boolean)) break;
        await delay(1000);
    }
    for (const page of guests) assert.ok(await page.read(ready));
    assert.ok(await guests[6].read('attempts>=6'));
    console.log('Recovered chunk 0 after',await guests[6].read('attempts'),'requests');
    await host.read('hostPlayback.click()',true);
    await Promise.all(guests.map(p=>waitFor(()=>p.read('localVideo.currentTime>0.25 && !localVideo.paused'))));
    await delay(800);
    for (const page of guests) {
        const frames=await page.read('localVideo.getVideoPlaybackQuality().totalVideoFrames');
        assert.ok(frames>4);
        console.log(await page.read('swarmStatsText.textContent'),frames,'frames');
    }
    assert.deepEqual(errors,[]);
}
main().catch(async err=>{
    console.error(err,errors.slice(0,2));
    for(const p of tabs) console.log(await p.read('[swarmStatsText.textContent,localVideo.readyState,window.attempts,localVideo.error?.message]'));
    process.exitCode=1;
}).finally(async()=>{for(const t of tabs) await t.close()});
