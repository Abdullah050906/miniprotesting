const test = require('node:test');
const assert = require('node:assert/strict');

test('player reads take priority, receivers split the next window and backfill after seeking',async()=>{
    const {ChunkScheduler}=await import('../public/js/chunk-scheduler.js');
    const scheduler=new ChunkScheduler();
    const all=Array.from({length:3314},(_,i)=>i);
    const host={peerId:'host',hasChunks:new Set(all)};
    const options={total:all.length,cursor:1200,wanted:[1234],urgent:new Set([3300]),
        guests:['a','b','c','d'],self:'a',sources:[host],hostId:'host',eligible:()=>true};
    const a=scheduler.videoOrder(options);
    const b=scheduler.videoOrder({...options,self:'b'});
    assert.deepEqual(a.slice(0,5),[1234,3300,1200,1201,1202]);
    assert.ok(a.slice(5,13).every(i=>i%4===0));
    assert.ok(b.slice(5,13).every(i=>i%4===1));
    assert.equal(a.length,new Set(a).size);
    assert.ok(a.slice(2,49).every(i=>i>=1200 && i<1248));
    assert.deepEqual(scheduler.videoOrder({...options,cursor:3313,eligible:i=>i===33}),[33]);
});

test('verified guest seed preferred, stalled and saturated sources bypassed',async()=>{
    const {ChunkScheduler}=await import('../public/js/chunk-scheduler.js');
    const scheduler=new ChunkScheduler();
    const guest={peerId:'g',inflight:new Map(),windowSize:1};
    const host={peerId:'h',inflight:new Map(),windowSize:2};
    const choose=state=>scheduler.chooseSource([host,guest],state,'h',200,false);
    assert.equal(choose(),guest);
    guest.slowUntil=300;
    assert.equal(choose(),host);
    guest.slowUntil=0;
    assert.equal(choose({tried:new Set(['g'])}),host);
    guest.inflight.set(2,{});
    assert.equal(choose(),host);
    host.inflight.set(3,{});
    host.inflight.set(4,{});
    assert.equal(choose(),undefined);
});

test('imminent deadlines precede rarities on both sides of a seek',async()=>{
    const {ChunkScheduler}=await import('../public/js/chunk-scheduler.js');
    const scheduler=new ChunkScheduler();
    const options={cursor:10,total:30,duration:15,rate:1,buffered:4};
    const deadlines=scheduler.deadlines(options);
    assert.deepEqual(deadlines,{band:2,end:14});
    assert.equal(scheduler.deadlines({...options,buffered:7}).end,10);
    assert.ok(scheduler.deadlines({...options,rate:1.08}).end>14);
    const sources=[{peerId:'h',hasChunks:new Set([1,2,10,11,12,13,15,16])},
        {peerId:'g',hasChunks:new Set([1,10,11,12,13,15])}];
    const order=scheduler.videoOrder({...options,deadlines,sources,hostId:'h',wanted:[11],
        urgent:new Set(),eligible:i=>sources.some(p=>p.hasChunks.has(i)),guests:['a'],self:'a'});
    assert.deepEqual(order,[11,10,12,13,2,16,1,15]);
});

test('coverage requires a connected owner and the authoritative hash',async()=>{
    const {ChunkScheduler}=await import('../public/js/chunk-scheduler.js');
    const scheduler=new ChunkScheduler();
    const store=new Set([0]),sources=[{hasChunks:new Set([1,2])}];
    assert.equal(scheduler.missingCoverage(4,store,['a','b',null,'d'],sources),2);
    assert.equal(scheduler.missingCoverage(4,store,['a','b','c','d'],[]),3);
    store.add(3);
    assert.equal(scheduler.missingCoverage(4,store,['a','b','c','d'],sources),0);
});
