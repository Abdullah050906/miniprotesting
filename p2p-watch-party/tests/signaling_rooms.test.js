const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, unpack } = require('../server/signaling');

test('Signaling validation accepts bounded browser and legacy frames', () => {
    for (const payload of [{offer:{type:'offer',sdp:'v=0\r\n'}},
        {answer:{type:'answer',sdp:'v=0\r\n'}}, {ice:{candidate:'',sdpMid:null,sdpMLineIndex:0}},
        {restartIce:true}, {reconnect:true}]) {
        assert.ok(!validate({target:'peer_1',payload}));
        assert.ok(!validate({type:'SIGNAL',version:1,roomId:'movie',target:'peer_1',payload}));
    }
    assert.ok(!validate({type:'NTP_PING',t1:0}));
});

test('Reject malformed fields before membership or signal dispatch', () => {
    for (const frame of [null, [], {type:'constructor'}, {type:{}}, {type:'JOIN_ROOM',roomId:[]},
        {type:'JOIN_ROOM',roomId:'room',inviteToken:22}, {type:'CREATE_ROOM',roomId:'x',displayName:'x'.repeat(81)},
        {type:'LEAVE_ROOM',version:1}, {type:'ROOM_CHAT',text:'x'.repeat(2001)},
        {type:'ROOM_CHAT',text:' ',roomId:'x'}, {type:'NTP_PING',t1:null},
        {target:'peer_1',payload:{ice:{candidate:[],sdpMid:null}}},
        {target:'peer_1',payload:{reconnect:true,unexpected:1}},
        {type:'SIGNAL',target:'peer_1',from:'pretend',payload:{reconnect:true}}]) {
        assert.equal(typeof validate(frame), 'string');
    }
});

test('Version one envelope binds room and validates before dispatch', () => {
    const frame = { version:1, type:'SIGNAL_OFFER', messageId:'one', roomId:'a',
        payload:{target:'peer_1', offer:{type:'offer',sdp:'v=0'}} };
    assert.ok(!validate(unpack(frame)));
    assert.equal(unpack(frame).roomId,'a');
    assert.ok(validate(unpack({...frame, payload:{...frame.payload, from:'someone'}})));
    assert.ok(validate(unpack({...frame, messageId:[]})));
    assert.ok(validate(unpack({...frame, type:{toString:'bad'}})));
    const create = unpack({type:'CREATE_ROOM', version:1, messageId:'new', payload:{}});
    assert.ok(!validate(create));
    assert.ok(create.roomId);
});
