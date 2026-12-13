const test=require('node:test');
const assert=require('node:assert/strict');
const runtime=import('../public/js/sync-controller.js');
const context={roomId:'A',hostId:'H',hostEpoch:2,mediaId:'M'};
const snapshot={...context,version:1,sequence:1,revision:3,type:'PLAY_CONTROL',
    action:'snapshot',state:'playing',sentAt:10000,position:10,rate:1};
const beacon={...snapshot,type:'SYNC_BEACON',sequence:2};
const input={now:10000,position:10,duration:90,targetReady:true};
async function follower() {
    const {SyncController}=await runtime;
    const c=new SyncController();
    c.reset(context);
    assert.ok(c.accept(snapshot,'H',10000,true));
    c.step(input);
    return c;
}

test('four timestamps remove server processing and tolerate jitter, spikes and reordering',async()=>{
    const {RoomClock}=await runtime;
    for (const offset of [-1461,425]) {
        const c=new RoomClock();
        for(const [i,delay] of [10,11,9,12,8].entries()) {
            const t1=20000+100*i;
            const p=c.ping(t1);
            const t2=t1+offset+delay;
            assert.ok(c.pong({...p,t2,t3:t2+4},t1+24));
        }
        assert.equal(c.rtt,20);
        assert.equal(c.offset,offset);
        const old=c.ping(21000);
        assert.ok(c.pong({...c.ping(21100),t2:21110+offset,t3:21110+offset},21120));
        assert.equal(c.pong({...old,t2:21010+offset,t3:21010+offset},21125),false);
        assert.equal(c.pong({...c.ping(22000),t2:22010+offset,t3:22020+offset},23000),false);
        assert.equal(c.pong({...c.ping(24000),t2:24010,t3:24001},24020),false);
        assert.equal(c.offset,offset);
    }
});

test('projection, freshness, role, epoch, sequence and media isolation',async()=>{
    const {projectedPosition}=await runtime;
    assert.equal(projectedPosition({...snapshot,rate:1.5},10200),10.3);
    assert.equal(projectedPosition({...snapshot,state:'paused'},10200),10);
    const c=await follower();
    for (const fields of [{mediaId:'old'},{roomId:'B'},{sequence:1},{hostEpoch:1},
        {sentAt:7000},{sentAt:11000},{revision:2},{position:NaN},{rate:Infinity},{state:'paused'}])
        assert.equal(c.accept({...beacon,...fields},'H',10000,false),false);
    assert.equal(c.accept(beacon,'forged',10000,false),false);
    assert.equal(c.accept(beacon,'H',10000,true),false);
    assert.ok(c.accept(beacon,'H',10000,false));
    assert.equal(c.accept(beacon,'H',10000,false),false);
    c.reset({...context,hostId:'G',hostEpoch:3});
    assert.equal(c.accept(snapshot,'H',10000,true),false);
    assert.equal(c.accept({...beacon,hostEpoch:3},'G',10000,false),false);
    assert.ok(c.accept({...snapshot,hostEpoch:3},'G',10000,true));
    c.reset({...context,hostId:null});
    assert.equal(c.accept(snapshot,'H',10000,true),false);
});

test('both signs converge under jitter with bounded rate and no seek',async()=>{
    for (const initial of [-1,-0.45,0.45,1]) {
        const c=await follower();
        let error=initial;
        for(let i=0;i<150;i++) {
            const jitter=i ? 0.005*Math.sin(i) : 0;
            const now=10000+150*i;
            assert.ok(c.accept({...beacon,sequence:i+2,position:10+i*0.15+jitter,sentAt:now},'H',now,false));
            const d=c.step({...input,now,position:10+i*0.15+error});
            if (!i) assert.equal(d.playbackRate,initial>0?0.92:1.08);
            assert.ok(d.playbackRate>=0.92 && d.playbackRate<=1.08);
            assert.equal(d.seek,undefined);
            error+=(d.playbackRate-1)*0.15;
        }
        assert.ok(Math.abs(error)<0.04);
    }
    const c=await follower();
    for(const e of [0.029,0.031,-0.032,0.029,0.036])
        assert.equal(c.step({...input,position:10+e}).playbackRate,1);
});

test('hold during stalls, cooldown, verified buffer and paused late join',async()=>{
    const c=await follower();
    for(const flags of [{seeking:true},{activation:true},{buffering:true},{targetReady:false}])
        for(let i=0;i<4;i++) assert.equal(c.step({...input,position:12,...flags}).seek,undefined);
    assert.equal(c.step({...input,position:12}).seek,10);
    for(let i=0;i<6;i++) assert.equal(c.step({...input,position:12}).seek,undefined);
    assert.ok(c.accept({...snapshot,revision:4,sequence:3,state:'paused',position:23},'H',10000,true));
    assert.equal(c.step({...input,buffering:true}).seek,undefined);
    assert.equal(c.step(input).seek,23);
    assert.equal(c.step({...input,paused:true}).seek,undefined);
});

test('an explicit end reaches EOF even within the normal deadband',async()=>{
    const c=await follower();
    assert.ok(c.accept({...snapshot,sequence:2,revision:4,state:'paused',action:'pause',position:90},'H',10000,true));
    assert.equal(c.step({...input,position:89.997}).seek,90);
    assert.equal(c.step({...input,position:90,paused:true}).seek,undefined);
});

test('starvation and delayed presentation suspend correction without losing the host timeline',async()=>{
    const c=await follower();
    for(const flags of [{starvation:true},{decoderLate:true}]) {
        const d=c.step({...input,position:9.5,...flags});
        assert.equal(d.playbackRate,1);
        assert.equal(d.seek,undefined);
    }
    assert.equal(c.step({...input,position:9.5}).playbackRate,1.08);
    assert.ok(c.accept({...snapshot,sequence:3,revision:4,state:'paused',action:'pause'},'H',10000,true));
    assert.ok(c.step({...input,buffering:true,starvation:true}).pause);
});
test('same revision snapshots refresh position without repeated alignment and track host speed',async()=>{
    const c=await follower();
    assert.ok(c.accept({...snapshot,sequence:2,rate:1.04},'H',10000,true));
    assert.equal(c.step(input).playbackRate,1.04);
    assert.ok(c.accept({...snapshot,sequence:3,rate:1.04},'H',10000,true));
    const d=c.step({...input,position:9.55});
    assert.equal(d.seek,undefined);
    assert.equal(d.playbackRate,1.08);
});
