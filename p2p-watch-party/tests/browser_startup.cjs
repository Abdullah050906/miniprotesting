const assert=require('node:assert/strict');
const path=require('node:path');
const {tab,tabs,errors,waitFor}=require('./browser_rooms.cjs');
const [origin,,debug]=process.argv.slice(2);
async function main(){
    const host=await tab(),room='startup-'+Date.now();
    await host.join(room,'Source','host');
    const {root}=await host.call('DOM.getDocument');
    const {nodeId}=await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[path.join(process.env.MP4_FIXTURES,'watch-48.mp4')]});
    await waitFor(()=>host.read('localVideo.readyState>=3'));
    const samples=[];
    for(let i=0;i<10;i++){
        const g=await tab('/',origin,debug);
        await g.read(`guestBtn.addEventListener('click',()=>window.started=performance.now(),true);
            localVideo.addEventListener('canplay',()=>window.elapsed=performance.now()-started,{once:true});`);
        await g.join(room,'Viewer'+i,'guest');
        await waitFor(()=>g.read('window.elapsed>0'));
        samples.push(await g.read('elapsed'));
        await g.read('leaveRoomBtn.click()',true);
        await g.close();
    }
    console.log('join to canplay ms',samples);
    assert.ok(samples.every(ms=>ms<=5000));
    assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e,errors.slice(0,2));process.exitCode=1}).finally(async()=>{for(const p of tabs)await p.close()});
