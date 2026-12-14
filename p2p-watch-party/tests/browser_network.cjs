// Optional test-only node-turn@0.0.6, installed outside the application.
// Use a random loopback credential and impair only this test's relay sockets.
const assert=require('node:assert/strict');
const path=require('node:path');
const {tab,tabs,waitFor,delay,errors}=require('./browser_rooms.cjs');
const [origin,,debug]=process.argv.slice(2);
const Turn=require('node-turn');
const {randomUUID}=require('node:crypto');
const {once}=require('node:events');
const credential=randomUUID();
const relay=new Turn({listeningIps:['127.0.0.1'],relayIps:['127.0.0.1'],listeningPort:34789,
    authMech:'long-term',credentials:{tester:credential},debugLevel:'ERROR'});
let limited=true,packets=0,dropped=0,bytes=0;
function shape(socket){
    const listeners=socket.listeners('message');
    socket.removeAllListeners('message');
    let next=0;
    socket.on('message',(data,info)=>{
        const forward=()=>listeners.forEach(fn=>fn.call(socket,data,info));
        bytes+=data.length;
        if(!limited)return forward();
        if(++packets%100===0){dropped++;return}
        const now=performance.now();
        next=Math.max(next,now)+data.length*1000/160000;
        // Repeating delay variation on real relay datagrams. No packet fabrication.
        const variation=process.env.TEST_JITTER ? (Math.floor(packets/64)%5-2)*5 : 0;
        setTimeout(forward,next-now+40+variation);
    });
}
async function main(){
    relay.start();
    await once(relay.network.sockets[0],'listening');
    const h=await tab(),g=await tab('/',origin,debug);
    const room='pressure-'+Date.now();
    const config={iceTransportPolicy:'relay',iceServers:[
        {urls:'turn:127.0.0.1:34789?transport=udp',username:'tester',credential}]};
    for(const p of [h,g])await p.read('window.RTCPeerConnection=class extends RTCPeerConnection{constructor(){super('+JSON.stringify(config)+')}}');
    await g.read(`(async()=>{
        const {ChunkStore}=await import('/js/chunk-store.js');
        const add=ChunkStore.prototype.add;
        window.verified=0;window.shown=0;
        ChunkStore.prototype.add=function(i,b){verified+=b.byteLength;return add.apply(this,arguments)};
        window.RTCPeerConnection=class extends RTCPeerConnection {
            constructor(...args){super(...args);window.connection=this}
        };
        localVideo.requestVideoFrameCallback(function frame(){
            shown++;localVideo.requestVideoFrameCallback(frame);
        });
        window.sample=async()=>{
            const stats=await connection.getStats();
            const transport=[...stats.values()].find(r=>r.type==='transport' && r.selectedCandidatePairId);
            const pair=stats.get(transport?.selectedCandidatePairId);
            return {verified,shown,position:localVideo.currentTime,rate:localVideo.playbackRate,
                ready:localVideo.readyState,paused:localVideo.paused,status:telemetryState.textContent,
                local:stats.get(pair?.localCandidateId)?.candidateType,remote:stats.get(pair?.remoteCandidateId)?.candidateType,
                rtt:pair?.currentRoundTripTime};
        };
    })()`);
    await h.join(room,'Source','host');
    await g.join(room,'Receiver','guest');
    await waitFor(()=>g.read("window.connection?.connectionState==='connected'"));
    for (const allocation of Object.values(relay.allocations))
        for(const socket of allocation.sockets)shape(socket);
    const {root}=await h.call('DOM.getDocument');
    const {nodeId}=await h.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    const file=path.join(process.env.MP4_FIXTURES,'watch-48.mp4');
    const size=require('node:fs').statSync(file).size;
    await h.call('DOM.setFileInputFiles',{nodeId,files:[file]});
    await waitFor(()=>h.read('localVideo.readyState>=3'));
    await h.read('hostPlayback.click()',true);
    const start=Date.now();
    let after,final;
    for(let i=0;i<=40;i++){
        final=await g.read('sample()');
        if(i%5===0)console.log(Date.now()-start,JSON.stringify(final));
        if(i===15){after=final;limited=false;console.log('Shaped',{packets,dropped,bytes})}
        if(i>15 && final.verified===size && final.shown>after.shown+24 && !final.paused)break;
        await delay(1000);
    }
    console.log('At release and recovery',after,final,Date.now()-start);
    assert.equal(final.local,'relay');
    assert.equal(final.remote,'relay');
    assert.ok(dropped>0);
    assert.ok(after.verified>0 && after.verified<size,'No measured RTC throttling');
    assert.equal(final.verified,size);
    assert.ok(final.shown>after.shown+24 && !final.paused);
    assert.deepEqual(errors,[]);
}
main().catch(e=>{console.error(e,errors.slice(0,2));process.exitCode=1}).finally(async()=>{
    for(const p of tabs)await p.close();
    relay.stop();
    // This dedicated child owns only disposable TURN allocation timers.
    process.exit(process.exitCode||0);
});
