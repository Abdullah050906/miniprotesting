const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {tab,tabs,waitFor,delay,errors} = require('./browser_rooms.cjs');
const [origin,hostDebug,guestDebug] = process.argv.slice(2);
const fixture = seconds => path.join(process.env.MP4_FIXTURES || require('node:os').tmpdir(), 'watch-'+seconds+'.mp4');
const state = '({frames:window.framesShown,time:localVideo.currentTime,src:localVideo.currentSrc,owned:window.store?.size,progress:swarmStatsText.textContent,blocked:window.blocked?.length,error:localVideo.error?.message})';
async function select(host,filename) {
    const {root} = await host.call('DOM.getDocument');
    const {nodeId} = await host.call('DOM.querySelector',{nodeId:root.nodeId,selector:'#videoFilePicker'});
    await host.call('DOM.setFileInputFiles',{nodeId,files:[filename]});
}
async function main() {
    const host=await tab(), guest=await tab('/',origin,guestDebug);
    const room='progress-'+Date.now();
    await guest.read(`(async()=>{
        const {ChunkStore}=await import('/js/chunk-store.js');
        const add=ChunkStore.prototype.add;
        ChunkStore.prototype.add=function(...args){window.store=this;return add.apply(this,args)};
        const send=RTCDataChannel.prototype.send;
        window.eventsSeen=[];
        for(const type of ['loadedmetadata','loadeddata','canplay','playing','error']) {
            localVideo.addEventListener(type,()=>eventsSeen.push([type,localVideo.networkState,localVideo.readyState,
                localVideo.duration,localVideo.currentTime,localVideo.error?.code,localVideo.error?.message]));
        }
        window.blocked=[];window.hold=true;window.queued=[];window.reads=[];
        navigator.serviceWorker.addEventListener('message',({data})=>{
            if(data.type==='STREAM_READ' && data.index!==null) reads.push(data.index);
        });
        window.cancelled=[];
        navigator.serviceWorker.addEventListener('message',event=>{
            if(event.data?.type==='STREAM_READ') event.ports[0].addEventListener('message',e=>{
                if(e.data==='cancel') cancelled.push(event.data.index);
            });
        });
        window.rangeTest=async (range,url=localVideo.currentSrc)=>{
            const response=await fetch(url,{headers:range?{Range:range}:{}});
            const bytes=new Uint8Array(await response.arrayBuffer());
            return [response.status,response.headers.get('content-range'),response.headers.get('content-length'),
                response.headers.get('content-type'),await (await import('/js/binary-transfer.js')).sha256(bytes),
                response.headers.get('accept-ranges'),bytes.length];
        };
        RTCDataChannel.prototype.send=function(data){
            if(this.label==='bulk-stream' && typeof data==='string'){
                const m=JSON.parse(data);
                if(hold && m.type==='REQUEST_CHUNK' && m.index>=32 && m.index<(window.tailStart ?? Infinity)){
                    blocked.push(m.index);queued.push(()=>{if(!hold || m.index>=window.tailStart)send.call(this,data)});return;
                }
            }
            send.call(this,data);
        };
        window.framesShown=0;
        localVideo.requestVideoFrameCallback(function next(){framesShown++;localVideo.requestVideoFrameCallback(next)});
    })()`);
    await host.join(room,'Host','host');
    await guest.join(room,'Guest','guest');
    await select(host,fixture(48));
    await waitFor(()=>host.read('localVideo.readyState>=3'));
    await host.read('hostPlayback.click()',true);
    await guest.call('Page.bringToFront');
    await waitFor(()=>guest.read('framesShown>=5 && blocked.length>0'));
    const a=await guest.read(state);
    await delay(900);
    const b=await guest.read(state);
    console.log('Guest samples',...[a,b].map(({src,...sample})=>({...sample,path:new URL(src).pathname})));
    assert.ok(b.time>a.time && b.frames>a.frames && b.owned>0 && b.owned<=32);
    assert.ok(b.owned<Math.ceil(fs.statSync(fixture(48)).size/65536));
    assert.match(b.src,/\/stream\?/);
    const original=fs.readFileSync(fixture(48));
    async function checkRange(range,bytes,expected,start=0,end=bytes.length-1) {
        const actual=await guest.read('rangeTest('+JSON.stringify(range)+')');
        const digest=require('node:crypto').createHash('sha256').update(bytes.subarray(start,end+1)).digest('hex');
        assert.deepEqual(actual,[expected,range?'bytes '+start+'-'+end+'/'+bytes.length:null,
            String(end-start+1),'video/mp4',digest,'bytes',end-start+1]);
    }
    await checkRange('bytes=65531-65546',original,206,65531,65546);
    for(const range of ['bytes=-0','bytes=3-2','bytes=0-1,3-4','bytes=999999999-','bytes=1x-5']) {
        const r=await guest.read('rangeTest('+JSON.stringify(range)+')');
        assert.deepEqual(r.slice(0,3),[416,'bytes */'+original.length,'0']);
    }
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>guest.read('localVideo.paused'));
    console.log('Media events',await guest.read('eventsSeen'));
    assert.equal(await guest.read(`(async()=>{
        const r=await fetch(localVideo.currentSrc,{headers:{Range:'bytes=2097150-2097155'}});
        if(r.status!==206 || r.headers.get('content-length')!=='6') return 'bad headers';
        try {await r.arrayBuffer();return 'unexpected EOF'}catch(e){return e.name}
    })()`),'TypeError');
    console.log('Truncated response rejected after commitment');
    await guest.read(`window.abortRead=new AbortController();
        window.cancelResult=fetch(localVideo.currentSrc,{headers:{Range:'bytes=5242880-5242881'},
            signal:abortRead.signal}).then(r=>r.status,e=>e.name);void 0`);
    await waitFor(()=>guest.read('reads.includes(80)'));
    assert.equal(await guest.read('abortRead.abort();cancelResult'),'AbortError');
    await waitFor(()=>guest.read('cancelled.includes(80)'));
    console.log('Cancelled missing read released');
    const timedOut=await guest.read("rangeTest('bytes=5308416-5308417')");
    assert.equal(timedOut[0],503);
    console.log('Missing read returned 503');
    await guest.read('reads.length=0;blocked.length=0');
    await guest.call('ServiceWorker.enable');
    await guest.read(`window.interrupted=rangeTest('bytes=-4').then(r=>r[0],()=>0);void 0`);
    await waitFor(()=>guest.read('reads.includes(177)'));
    await guest.call('ServiceWorker.stopAllWorkers');
    const interrupted=await guest.read('interrupted');
    assert.ok([0,503].includes(interrupted));
    console.log('Worker stopped during tail read',interrupted);
    await checkRange('bytes=0-15',original,206,0,15);
    await host.read('localVideo.currentTime=36');
    await waitFor(()=>guest.read('reads.some(i=>i>=120 && i<150)'));
    await waitFor(()=>guest.read('reads.some(i=>i>=120 && i<150 && blocked.includes(i))'));
    console.log('Seek demand and requests',await guest.read('[reads.slice(-6),blocked.slice(-10)]'));
    const beforeStall = await guest.read('localVideo.currentSrc');
    if (process.env.TEST_LONG_STALL) {
        await delay(18000);
        console.log('Delayed seek',await guest.read('eventsSeen.slice(-2)'));
    }
    await guest.read('hold=false;queued.splice(0).forEach(send=>send())');
    await waitFor(()=>guest.read('!localVideo.seeking && localVideo.currentTime>=35 && localVideo.readyState>=3'));
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>guest.read('!localVideo.paused && localVideo.currentTime>36.4'));
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>guest.read('store.size==='+Math.ceil(original.length/65536)));
    await guest.call('ServiceWorker.enable');
    await guest.call('ServiceWorker.stopAllWorkers');
    const missingFirst=await guest.read(`(async()=>{
        const first=store.get(0);
        store.chunks.delete(0);
        try { return await rangeTest('bytes=0-15'); }
        finally { store.chunks.set(0,first); }
    })()`);
    assert.deepEqual(missingFirst.slice(0,4),[503,null,'0',null]);
    await checkRange('bytes=-512',original,206,original.length-512);
    await checkRange('bytes='+(original.length-1024)+'-',original,206,original.length-1024);
    await checkRange('bytes='+(original.length-1)+'-99999999',original,206,original.length-1);
    await Promise.all([checkRange(null,original,200),
        checkRange('bytes=65533-133000',original,206,65533,133000)]);
    assert.equal((await guest.read("rangeTest('bytes="+original.length+"-')"))[0],416);
    // Mutate only failed probe responses after the real worker supplies the bytes.
    assert.deepEqual(await guest.read(`(async()=>{
        const {probeStream}=await import('/js/player-stream.js');
        const real=window.fetch,results=[];
        try {
            for(const mode of ['range','body']){
                window.fetch=async(...args)=>{
                    const response=await real(...args);
                    const headers=new Headers(response.headers);
                    if(mode==='range') headers.set('Content-Range','bytes 1-16/17');
                    const bytes=await response.arrayBuffer();
                    return new Response(mode==='body'?bytes.slice(1):bytes,{status:206,headers});
                };
                try {await probeStream(localVideo.currentSrc,{size:${original.length}},store)}
                catch(e){results.push(e.message.startsWith('Invalid media response'))}
            }
        } finally {window.fetch=real}
        return results;
    })()`),[true,true]);
    console.log('Worker restart and exact ranges passed');
    const stale=await guest.read('localVideo.currentSrc');

    // Use a second page in the same browser context to exercise the shared registration.
    const sibling=await guest.read(`(async()=>{
        const sibling=window.open('/?room=isolated','_blank');
        try {
            for(let i=0;i<100 && !sibling.document.getElementById('hostBtn')?.onclick;i++)
                await new Promise(r=>setTimeout(r,50));
            const response=await sibling.fetch(localVideo.currentSrc);
            return response.status;
        } finally { sibling.close(); }
    })()`,true);
    assert.equal(sibling,410);

    await guest.read(`window.originalPlay=localVideo.play;
        localVideo.play=()=>Promise.reject(new DOMException('blocked','NotAllowedError'))`);
    await select(host,fixture(2));
    await waitFor(()=>guest.read('localVideo.currentSrc!=='+JSON.stringify(stale)+' && localVideo.readyState>=3 && localVideo.duration<3'));
    assert.equal(await guest.read('fetch('+JSON.stringify(stale)+').then(r=>r.status)'),410);
    await checkRange(null,fs.readFileSync(fixture(2)),200);
    await host.read('hostPlayback.click()',true);
    await waitFor(()=>guest.read("!enablePlayback.classList.contains('hidden')"));
    await guest.read('localVideo.play=originalPlay');
    await guest.click('enablePlayback');
    await waitFor(()=>guest.read('!localVideo.paused && localVideo.currentTime>0.1'));
    await waitFor(()=>guest.read('localVideo.ended'));
    console.log('Replacement, activation, isolation and EOF passed');
    let tailUrl;
    for (const variant of ['tail','silent']) {
        const file=fixture(variant);
        const total=Math.ceil(fs.statSync(file).size/65536);
        const previous=await guest.read('localVideo.currentSrc');
        await guest.read('window.tailStart='+(total-3)+';hold=true;queued=[];blocked=[]');
        if (variant==='tail') await guest.read('window.tailStart=Infinity');
        if (variant==='silent') {
            await guest.read("reads.length=0;window.replaced=rangeTest('bytes=6553600-6553601').then(r=>r[0],()=>0);void 0");
            await waitFor(()=>guest.read('reads.includes(100)'));
        }
        await select(host,file);
        if (variant==='silent') assert.equal(await guest.read('replaced'),410);
        if (variant==='tail') {
            await waitFor(()=>guest.read("store.hasPayload(0) && blocked.includes("+(total-1)+") && playerStatus.textContent.includes('initialization')"));
            assert.equal(await guest.read("localVideo.hasAttribute('src')"),false);
            await guest.read('tailStart='+(total-3)+';queued.splice(0).forEach(send=>send())');
        }
        await waitFor(()=>guest.read('localVideo.currentSrc && localVideo.currentSrc!=='+JSON.stringify(previous)+' && localVideo.readyState>=3'));
        const before=await guest.read(state);
        if (variant==='tail') tailUrl=before.src;
        await host.read('hostPlayback.click()',true);
        await waitFor(()=>guest.read('localVideo.currentTime>0.7 && !localVideo.paused'));
        const after=await guest.read(state);
        assert.ok(after.frames>before.frames && after.owned<total && after.blocked>0);
        console.log(variant,'presented frames',after.frames-before.frames,'time',after.time,'chunks',after.owned,total);
        await host.read('hostPlayback.click()',true);
    }
    if(process.env.UNSUPPORTED_MP4) {
        const previous=await guest.read('localVideo.currentSrc');
        await select(host,process.env.UNSUPPORTED_MP4);
        await waitFor(()=>host.read("fileInfoText.textContent.includes('could not decode')"));
        assert.equal(await guest.read('localVideo.currentSrc'),previous);
        console.log('Unsupported video rejected by host probe');
    }
    await host.read(`const dt=new DataTransfer();dt.items.add(new File(['broken'],'broken.mp4',{type:'video/mp4'}));
        videoFilePicker.files=dt.files;videoFilePicker.dispatchEvent(new Event('change'))`);
    await waitFor(()=>host.read("fileInfoText.textContent.includes('Unsupported format')"));
    const expectedErrors={416:6,410:3,503:process.env.TEST_LONG_STALL ? 5 : 3};
    for(const error of errors) {
        const code=error.entry?.text.match(/status of (416|410|503) /)?.[1];
        assert.ok(code && error.entry.source==='network' && [stale,beforeStall,tailUrl].includes(error.entry.url) &&
            --expectedErrors[code]>=0,JSON.stringify(error));
    }
    console.log('No unexpected browser errors');
}
main().catch(async e=>{
    console.error(e,errors.slice(0,2));
    for(const t of tabs) console.log(await t.read('window.localVideo ? '+state+' : document.title'));
    process.exitCode=1;
}).finally(async()=>{for(const t of tabs)await t.close()});
