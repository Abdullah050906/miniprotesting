const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {Repository}=require('../server/database');
const {RoomManager}=require('../server/room-manager');
const {Compactor,windowMs,compactStateUpdates}=require('../server/state-compaction');
const {validate}=require('../server/signaling');

function fixture(t) {
    const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'state-test-'));
    const file=path.join(tmp,'test.sqlite');
    const repo=new Repository(file);
    const manager=new RoomManager(repo);
    const host={clientId:'peer_h',readyState:1,send(){}};
    manager.admit(host,{type:'CREATE_ROOM',roomId:'test'});
    const room=manager.rooms.get('test');
    t.after(()=>{
        if(repo.db.open) repo.close();
        fs.rmSync(tmp,{recursive:true,force:true});
    });
    return {file,repo,manager,room,host};
}
const media={type:'MEDIA_ACTIVE',mediaId:'m',digest:'a'.repeat(64),hostEpoch:1,sequence:1};
const play={type:'PLAY_CONTROL',mediaId:'m',hostEpoch:1,sequence:2,position:4,rate:1,action:'play',state:'playing'};

test('concurrent SQLite authors converge in either order and causal successors win',t=>{
    const {repo,room,file}=fixture(t);
    const second=new Repository(file);
    const a={vector:{peer_a:1},author:'peer_a',stamp:8,value:'A'};
    const b={vector:{peer_b:1},author:'peer_b',stamp:8,value:'B'};
    for(const [field,x,y] of [['one',a,b],['two',b,a]]) {
        repo.merge(room.generation,field,x);
        assert.equal(second.merge(room.generation,field,y).value,'B');
        const next={...a,vector:{peer_a:2,peer_b:1},value:'C',stamp:1};
        assert.equal(repo.merge(room.generation,field,next).value,'C');
        assert.equal(second.merge(room.generation,field,a).value,'C');
        assert.throws(()=>repo.merge(room.generation,field,{...next,value:'D'}),/Conflicting/);
    }
    const stale={...room};
    repo.commit(room,[{kind:'NEW'}]);
    assert.throws(()=>second.commit(stale,[{kind:'STALE'}]),/Stale/);
    second.close();
});

test('transaction rolls back snapshot and all events, including failed admission',t=>{
    const {repo,room,manager}=fixture(t);
    const event={id:'bad',kind:'TEST'};
    assert.throws(()=>repo.commit({...room,version:9},[event,event]),/UNIQUE/);
    assert.equal(repo.recover()[0].version,1);
    repo.maintain();
    assert.equal(repo.recover()[0].version,1);
    assert.equal(repo.find.get(room.generation,'server','bad'),undefined);
    assert.throws(()=>repo.commit({...room,version:0},[]),/Stale/);
    repo.db.exec("CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'injected'); END");
    assert.throws(()=>manager.admit({clientId:'peer_new'},{type:'JOIN_ROOM',roomId:'test',inviteToken:room.inviteToken}),/injected/);
    assert.equal(room.peers.size,1);
    assert.equal(manager.clientToRoom.size,1);
});

test('restart preserves committed events and control, fences authority, rejects expired rooms',t=>{
    const {file,repo,manager,room,host}=fixture(t);
    const token=room.peers.get(host.clientId).resumeToken;
    const record=(d,id)=>manager.record(host,room,d,id);
    assert.equal(record(media,'a'),undefined);
    assert.equal(record(play,'b'),undefined);
    assert.equal(record(play,'b'),undefined);
    assert.equal(record({...play,position:7},'b'),'EVENT_CONFLICT');
    assert.equal(record(play,'c'),'STALE_SEQUENCE');
    assert.equal(record({...play,sequence:3,hostEpoch:2},'d'),'STALE_EPOCH');
    assert.equal(record({...play,sequence:3,mediaId:'old'},'e'),'STALE_MEDIA');
    assert.equal(manager.record({clientId:'peer_g'},room,play,'g'),'HOST_REQUIRED');
    record({type:'CHUNK_INTEGRITY',mediaId:'m',index:0},'f');
    for(const id of ['x','x','y']) record({type:'ROOM_CHAT',text:'same'},id);
    assert.ok(!JSON.stringify(repo.recover()).includes(token));
    manager.admit({clientId:'peer_exp',send(){}},{type:'CREATE_ROOM',roomId:'expired'});
    repo.db.exec("UPDATE rooms SET expires=1 WHERE name='expired'");
    repo.close();
    const reopened=new Repository(file);
    const live=new RoomManager(reopened);
    const restored=live.rooms.get('test');
    assert.equal(live.rooms.size,1);
    assert.equal(restored.hostId,null);
    assert.equal(restored.hostEpoch,2);
    assert.equal(restored.media.digest,media.digest);
    assert.equal(restored.control.position,4);
    assert.equal(restored.peers.size,0);
    const count=kind=>reopened.db.prepare('SELECT count(*) n FROM events WHERE kind=?').get(kind).n;
    assert.equal(count('PLAY_CONTROL'),1);
    assert.equal(count('ROOM_CHAT'),2);
    assert.equal(count('CHUNK_INTEGRITY'),1);
    const join={type:'JOIN_ROOM',roomId:'test',resumeToken:token};
    assert.equal(live.admit(host,{...join,resumeToken:'invalid'}),'INVALID_RESUME');
    assert.equal(live.admit(host,join),undefined);
    assert.equal(restored.hostId,null);
    live.removeClient(host);
    assert.equal(reopened.recover().length,0);
    reopened.close();
});

test('RTT changes adjust anchored deadlines, stale sequences never replace new state',t=>{
    const {repo,room}=fixture(t);
    assert.deepEqual([0,99,100,299,300,10000].map(windowMs),[250,250,1000,1000,3000,3000]);
    const received=[];
    const c=new Compactor(batch=>received.push(...repo.diagnostics(batch)));
    const d={type:'PEER_PROGRESS',peerId:'p',mediaId:'m',generation:room.generation,sequence:1,value:{}};
    c.offer(d,1,0);
    c.adapt('p',500,100);
    c.offer({...d,sequence:3},500,200);
    c.offer({...d,sequence:2},500,400);
    c.flush(2999);
    assert.equal(received.length,0);
    c.flush(3000);
    c.offer(d,1,3100);
    c.flush(3400);
    assert.deepEqual(received.map(r=>r.sequence),[3]);
    c.offer({...d,sequence:4},500,3500);
    c.adapt('p',10,3900);
    assert.equal(received.at(-1).sequence,4);
    const all=['ROOM_CHAT','PLAY_CONTROL','HOST_CHANGED','JOINED_ROOM','CHUNK_INTEGRITY','UNKNOWN'].flatMap(type=>[{type},{type}]);
    assert.deepEqual(compactStateUpdates(all),all);
    assert.throws(()=>c.offer(all[0],1),/replaceable/);
    assert.ok(validate({...d,bytes:'bad'}));
    assert.ok(validate({...media,digest:'invalid'}));
    assert.ok(validate({...play,position:-1}));
});
