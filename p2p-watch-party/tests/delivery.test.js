const test=require('node:test');
const assert=require('node:assert/strict');
const delivery=import('../public/js/delivery.js');

test('identify both relay directions, route changes and missing stats',async()=>{
    const {selectedRoute}=await delivery;
    const s=new Map([['t',{type:'transport',selectedCandidatePairId:'pair'}],
        ['pair',{localCandidateId:'l',remoteCandidateId:'r',currentRoundTripTime:.12}]]);
    assert.equal(selectedRoute(s).route,'unknown');
    s.set('l',{candidateType:'relay'});
    assert.equal(selectedRoute(s).route,'relay');
    s.set('l',{candidateType:'host'});
    s.set('r',{candidateType:'relay'});
    assert.equal(selectedRoute(s).route,'relay');
    s.set('r',{candidateType:'srflx'});
    assert.equal(selectedRoute(s).rtt,120);
    assert.equal(selectedRoute(s).route,'direct');
    s.delete('pair');
    assert.equal(selectedRoute(s).route,'unknown');
});
test('verified delivery feedback, pressure, reserved read and stalled partial switch',async()=>{
    const {deliveryStats,delivered,arrivalMs,spare,shouldSwitch}=await delivery;
    const p={delivery:deliveryStats(),windowSize:3,queue:{bytes:0},bulkChannel:{bufferedAmount:0},inflight:new Map([[1,{}],[2,{}]])};
    assert.equal(spare(p,false),false);
    assert.equal(spare(p,true),true);
    for(let n=1;n<=100;n++)delivered(p,{sent:n*100-200,firstAt:n*100-90},65536,n*100,12);
    assert.ok(p.delivery.goodput>500000 && p.windowSize<=12);
    const before=p.windowSize;
    p.bulkChannel.bufferedAmount=800000;
    delivered(p,{sent:9900},65536,10100,12);
    assert.ok(p.windowSize<before);
    assert.ok(arrivalMs(p)>100);
    const req={sent:0,progressAt:1000,offset:8192};
    assert.equal(shouldSwitch(req,p,1100,p),false);
    assert.ok(shouldSwitch(req,p,2400,p));
    assert.equal(shouldSwitch({...req,verifying:true},p,2500,p),false);
});
test('a single source skips the verified prefix but fills holes after removal',async()=>{
    const {ChunkStore}=await import('../public/js/chunk-store.js');
    const {ChunkScheduler}=await import('../public/js/chunk-scheduler.js');
    const store=new ChunkStore();
    for(let i=0;i<10000;i++)store.add(i);
    store.delete(3);
    assert.equal(store.prefix,3);
    store.add(3);
    assert.equal(store.prefix,10000);
    let calls=0;
    const result=new ChunkScheduler().videoOrder({total:15273,cursor:2,deadlines:{end:2,band:1},
        prefix:store.prefix,guests:['g'],self:'g',sources:[{peerId:'h'}],hostId:'h',
        wanted:[14000],urgent:[],eligible:i=>{calls++;return !store.has(i)}});
    assert.deepEqual(result.slice(0,2),[14000,10000]);
    assert.ok(calls<=25);
    store.clear();
    assert.equal(store.prefix,0);
});
