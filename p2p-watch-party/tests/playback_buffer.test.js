const test=require('node:test');
const assert=require('node:assert/strict');
const api=import('../public/js/playback-buffer.js');
test('measured starvation extends lookahead without gating startup or complete media',async()=>{
    const {bufferPlan}=await api;
    const options={size:10000000,duration:10,rate:1,buffered:.1,waiting:true,missing:true,now:600,
        sources:[{delivery:{goodput:200000,last:590,jitter:80},inflight:new Map([[1,1]]),responseMs:100}]};
    const slow=bufferPlan(options);
    assert.ok(slow.atRisk && slow.lead>6 && slow.lead<=12);
    assert.equal(bufferPlan({...options,sources:[]}).atRisk,false);
    assert.equal(bufferPlan({...options,buffered:3}).atRisk,false);
    assert.equal(bufferPlan({...options,missing:false}).atRisk,false);
    options.sources[0].delivery.goodput=2000000;
    assert.equal(bufferPlan(options).atRisk,false);
});
test('recovery waits for the exact failed piece and limits attempts',async()=>{
    const {recoveryAction}=await api;
    const pieces=new Set([1,2,3,7,10]);
    const o={failed:8,has:i=>pieces.has(i),broken:true,elapsed:18200,attempts:0};
    assert.equal(recoveryAction(o),'wait');
    pieces.add(11);
    assert.equal(recoveryAction(o),'wait');
    pieces.add(8);
    assert.equal(recoveryAction(o),'reopen');
    assert.equal(recoveryAction({...o,attempts:2}),'manual');
});
test('parallel manifest assembly preserves order and exact final length',async()=>{
    const {CHUNK_SIZE,prepareFile,sha256}=await import('../public/js/binary-transfer.js');
    const bytes=new Uint8Array(CHUNK_SIZE*71+19);
    for(let i=0;i<bytes.length;i+=CHUNK_SIZE)bytes[i]=i/CHUNK_SIZE;
    const file=new File([bytes],'test.mp4');
    const {hashes}=await prepareFile(file);
    assert.equal(hashes.length,72);
    for (let i=0;i<72;i++)assert.equal(hashes[i],await sha256(bytes.slice(i*CHUNK_SIZE,(i+1)*CHUNK_SIZE)));
    await assert.rejects(prepareFile(file,AbortSignal.abort()),{name:'AbortError'});
});
