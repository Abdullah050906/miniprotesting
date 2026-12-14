// Use real browsers with no possible direct path. No test relay transport
// implementation is injected. The application must negotiate its own link.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const {tab,tabs,waitFor,errors,delay}=require('./browser_rooms.cjs');
const [origin,hostChrome,guestChrome]=process.argv.slice(2);
const large=process.env.TEST_795==='1';
const fixture=require('node:path').join(process.env.MP4_FIXTURES,large ? 'watch-795.mp4' : 'watch-48.mp4');
const room='fallback-'+Date.now();
const observations=()=>Promise.all(tabs.map(page=>page.read(`({
    state:roomDisplay.innerText,rows:peerTableBody.innerText,progress:swarmStatsText.innerText,
    video:localVideo.currentTime,frames:window.shown,faults:window.faults,
    links:window.links?.map(s=>s.readyState),calls:window.calls,wsBytes:window.wsBytes
})`)));
async function main(){
    assert.notEqual(hostChrome,guestChrome);
    const h=await tab(),g=await tab('/',origin,guestChrome);
    for(const p of [h,g]) await p.read(`(async()=>{
        window.shown=window.wsBytes=window.calls=0;
        window.faults=[];window.links=[];
        window.mainSocket=roomSocket;
        addEventListener('unhandledrejection',e=>faults.push(e.reason.name));
        const send=mainSocket.send;
        mainSocket.send=function(data){
            if(typeof data!=='string' || data.length>65536) faults.push('Invalid signaling payload');
            const m=JSON.parse(data);
            if (!['CREATE_ROOM','JOIN_ROOM','GET_INVITE','LEAVE_ROOM','SIGNAL','SIGNAL_OFFER','SIGNAL_ANSWER',
                'SIGNAL_ICE','RELAY_REQUEST','NTP_PING','PEER_PROGRESS','MEDIA_ACTIVE','PLAY_CONTROL',
                'CHUNK_INTEGRITY'].includes(m.type)) faults.push('Unexpected signaling type');
            wsBytes+=data.length;
            return send.call(this,data);
        };
        window.WebSocket=class extends WebSocket{
            constructor(...args){
                super(...args);
                if (new URL(this.url).host!==location.host) links.push(this);
            }
        };
        window.RTCPeerConnection=class extends RTCPeerConnection{
            constructor(conf){
                super({...conf,iceTransportPolicy:'relay',iceServers:[]});
                calls++;
            }
        };
        const {ChunkStore}=await import('/js/chunk-store.js');
        const add=ChunkStore.prototype.add;
        ChunkStore.prototype.add=function(i,buf){window.pieces=this;return add.call(this,i,buf)};
        localVideo.requestVideoFrameCallback(function frame(){
            if(!shown)window.firstPieces=window.pieces?.size;
            shown++;localVideo.requestVideoFrameCallback(frame);
        });
    })()`);
    await h.join(room,'Sender','host');
    const start=Date.now();
    await g.join(room,'Receiver','guest');
    const open=p=>p.read("peerTableBody.textContent.includes('Encrypted relay (WSS)') && peerTableBody.textContent.includes('open / control open')");
    for(const p of [h,g])await waitFor(()=>open(p));
    console.log('Fallback connected in',Date.now()-start,'ms');
    const {root}=await h.call('DOM.getDocument');
    const {nodeId}=await h.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    const selected=Date.now();
    await h.call('DOM.setFileInputFiles',{nodeId,files:[fixture]});
    await waitFor(()=>h.read('localVideo.readyState>=3'));
    await h.read('hostPlayback.click()',true);
    await waitFor(()=>g.read('shown>10 && !localVideo.paused'));
    const file=fs.readFileSync(fixture), total=Math.ceil(file.length/65536);
    if (large) assert.equal(total,795);
    const first=await g.read('firstPieces');
    console.log('First motion by', Date.now()-selected, 'ms, first frame at piece count',first);
    assert.ok(first>0 && first<total,'Expected progressive frames before completion, got '+first);
    for(let i=0;i<(large?510:120) && !(await g.read('pieces.size==='+total));i++){
        if (i%30===29) console.log('Elapsed',Date.now()-selected,'ms',await g.read('[pieces.size,shown,localVideo.currentTime]'));
        await delay(500);
    }
    console.log('Completion check after',Date.now()-selected,'ms');
    assert.equal(await g.read('pieces.size'),total);
    const hash=await g.read(`(async()=>{
        const {sha256}=await import('/js/binary-transfer.js');
        const parts=[];
        for(let i=0;i<${total};i+=8){
            const n=Math.min(8,${total}-i);
            parts.push(...await Promise.all(Array.from({length:n},(_,j)=>pieces.read(i+j))));
        }
        return sha256(await new Blob(parts).arrayBuffer());
    })()`);
    assert.equal(hash,createHash('sha256').update(file).digest('hex'));
    console.log('Verified',file.length,hash,'first frame at',first,'of',total,'pieces',await observations());
    await h.read('localVideo.pause()');
    await waitFor(()=>g.read('localVideo.paused'));
    const shown=await g.read('shown');
    await h.read('localVideo.play()',true);
    await waitFor(()=>g.read('shown>'+ (shown+10)+' && !localVideo.paused'));
    for(const p of [h,g]){
        assert.equal(await p.read('links.length===2 && links.every(s=>s.readyState===1) && mainSocket.readyState===1'),true);
        assert.equal(await p.read('calls>=1 && wsBytes<'+(large?520000:65536)+' && faults.length===0'),true);
    }
    const before=await g.read('shown');
    await g.read('links[0].close()');
    await waitFor(()=>g.read('links.length>=4'));
    for(const p of [h,g])await waitFor(()=>open(p));
    await waitFor(()=>g.read('shown>'+ (before+10)+' && !localVideo.paused'));
    assert.equal(await g.read('pieces.size'),total);
    console.log('Recovered from media socket closure',await observations());
    for(const p of [g,h]){
        await p.click('leaveRoomBtn');
        await waitFor(()=>p.read("document.getElementById('roomSetupModal')?.classList.contains('hidden')===false"));
    }
    assert.deepEqual(errors.map(e=>e.exceptionDetails?.text||e.entry?.source||'error'),[]);
}
main().catch(async e=>{
    console.error(e,await observations().catch(()=>[]),errors.map(e=>e.exceptionDetails?.text||e.entry?.source));
    process.exitCode=1;
}).finally(async()=>{for(const p of tabs)await p.close()});
