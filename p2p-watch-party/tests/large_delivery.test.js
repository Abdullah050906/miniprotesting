const test=require('node:test');
const assert=require('node:assert/strict');
const scheduler=import('../public/js/chunk-scheduler.js');
const storage=import('../public/js/chunk-store.js');
const later=()=>new Promise(resolve=>setImmediate(resolve));

test('large inventory ranks urgent and rare work with bounded eligibility scans and correct withdrawal',async()=>{
    const s=new (await scheduler).ChunkScheduler();
    const total=15273;
    const sources=['a','b','c'].map(peerId=>({peerId,hasChunks:new Set(),inflight:new Map(),windowSize:8}));
    s.reset();
    for(let i=0;i<total;i++)for(const p of sources){
        if(i===15000 && p!==sources[0])continue;
        p.hasChunks.add(i);s.offer(p,i);s.offer(p,i);
    }
    let checks=0;
    const opts={total,cursor:0,wanted:[12000],urgent:[],guests:['me','b','c'],self:'me',
        deadlines:{band:2,end:0},sources,hostId:'a',eligible:()=>{checks++;return true}};
    assert.deepEqual(s.videoOrder(opts).slice(0,2),[12000,15000]);
    assert.ok(checks<300);
    s.complete(15000);
    s.withdraw(sources[1],10);
    s.disconnect(sources[0]);
    assert.equal(s.owners.get(10).size,1);
    assert.ok(!s.owners.has(15000));
    s.reset();
    assert.equal(s.owners.size,0);
});

test('a fast host beats a low RTT seed with slow verified delivery',async()=>{
    const {arrivalMs,deliveryStats}=await import('../public/js/delivery.js');
    const s=new (await scheduler).ChunkScheduler();
    const owners=['h','g'].map((peerId,i)=>({peerId,inflight:new Map(),windowSize:8,
        responseMs:i?5:100,delivery:{...deliveryStats(),goodput:i?100000:2000000}}));
    assert.equal(s.chooseSource(owners,null,'h',0,false,arrivalMs),owners[0]);
});

test('committed overflow shares concurrent reads, checks integrity and fences replacement',async()=>{
    const {ChunkStore}=await storage;
    const {sha256}=await import('../public/js/binary-transfer.js');
    const store=new ChunkStore(),lost=[];
    const first=new Uint8Array([7]).buffer;
    let done,load,reads=0;
    const cache={writeBatch:()=>new Promise(resolve=>done=resolve),
        read:()=>{reads++;return new Promise(resolve=>load=resolve)},close(){}};
    store.configure({hashes:[await sha256(first)],limit:1,cache,remove:i=>lost.push(i),wake(){}});
    store.add(0,first);store.add(1,new ArrayBuffer(2));
    assert.equal(await store.read(0),first);
    done();await later();
    assert.equal(store.get(0),undefined);
    const a=store.read(0),b=store.read(0);
    assert.equal(reads,1);
    load(first);
    assert.deepEqual(await Promise.all([a,b]),[first,first]);
    const bad=store.read(0);load(new ArrayBuffer(1));
    assert.equal(await bad,undefined);
    assert.deepEqual(lost,[0]);
    assert.equal(store.has(0),false);
    store.add(2,first);done();await later();
    const stale=store.read(1);store.clear();load(first);
    assert.equal(await stale,undefined);
    assert.equal(store.size,0);
});

test('storage pressure and capacity failures bound the active set',async()=>{
    const store=new (await storage).ChunkStore();
    const rejectors=[];
    const cache={writeBatch:()=>new Promise((_,reject)=>rejectors.push(reject)),close(){}};
    store.configure({limit:2,hashes:[],cache,remove(){},wake(){}});
    for(let i=0;i<40;i++)store.add(i,new ArrayBuffer(4));
    assert.equal(store.pressure,true);
    assert.equal(rejectors.length,12);
    assert.equal(store.writing.size,24);
    for(const reject of rejectors)reject(Error('quota'));
    await later();
    assert.ok(store.limited && store.size===2 && store.hasPayload(39));
});

test('hash publication covers every page once with tail initialization ahead of bulk work',async()=>{
    const {hashOrder,PAGE,CHUNK_SIZE}=await import('../public/js/binary-transfer.js');
    const totalChunks=15273;
    const pages=hashOrder({totalChunks,movie:{offset:15000*CHUNK_SIZE,size:32}},60,120);
    assert.deepEqual(pages.slice(0,3),[0,117*PAGE,59*PAGE]);
    assert.deepEqual(pages.sort((a,b)=>a-b),Array.from({length:Math.ceil(totalChunks/PAGE)},(_,i)=>i*PAGE));
});

test('cold playback overlaps four reads, reuses the lookahead and drops it on a seek',async()=>{
    const store=new (await storage).ChunkStore();
    const {sha256}=await import('../public/js/binary-transfer.js');
    const bytes=new ArrayBuffer(16);
    const calls=[];
    const cache={read:async i=>{calls.push(i);return bytes},close(){}};
    store.configure({hashes:Array(20).fill(await sha256(bytes)),cache,remove(){},wake(){}});
    for(let i=0;i<20;i++)store.cold.add(i);
    assert.equal(await store.playback(0),bytes);
    assert.deepEqual(calls,[0,1,2,3]);
    await Promise.all(store.ahead.values());
    await store.playback(1);
    assert.deepEqual(calls,[0,1,2,3,4]);
    await Promise.all(store.ahead.values());
    await store.playback(12);
    assert.deepEqual([...store.ahead.keys()],[13,14,15]);
    store.clear();
    assert.equal(store.ahead.size,0);
});

test('page reads preserve hash order and cold batches stay readable until commit', async()=>{
    const {prepareFile,CHUNK_SIZE,PAGE,sha256}=await import('../public/js/binary-transfer.js');
    const src=new Uint8Array(CHUNK_SIZE*(2*PAGE+1)+19);
    for(let i=0;i<src.length;i+=CHUNK_SIZE)src[i]=i/CHUNK_SIZE%251;
    const file=new File([src],'fixture.mp4',{type:'video/mp4'});
    const starts=[],slice=file.slice.bind(file);
    file.slice=(start,end)=>{starts.push(start);return slice(start,end)};
    const {hashes}=await prepareFile(file,undefined,{offset:2*PAGE*CHUNK_SIZE,size:16});
    assert.deepEqual(starts,[0,2*PAGE*CHUNK_SIZE,PAGE*CHUNK_SIZE]);
    for(const i of [0,31,32,127,128,255,256,257])
        assert.equal(hashes[i],await sha256(src.subarray(i*CHUNK_SIZE,(i+1)*CHUNK_SIZE)));
    const store=new (await storage).ChunkStore();
    let commit;
    const cache={writeBatch:entries=>{
        assert.equal(entries.length,12);
        return new Promise(resolve=>commit=resolve);
    },close(){}};
    store.configure({limit:24,cache,hashes,wake(){},remove(){}});
    for(let i=0;i<25;i++)store.add(i,new ArrayBuffer(8));
    assert.equal(store.get(11).byteLength,8);
    commit();await later();
    assert.equal(store.cold.size,12);
    assert.equal(store.chunks.size,13);
    assert.equal(store.size,25);
});
