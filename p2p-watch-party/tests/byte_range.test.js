const test = require('node:test');
const assert = require('node:assert/strict');
const ranges = import('../public/js/byte-range.js');

test('whole resource, inclusive ranges, suffixes, clipping and single byte EOF',async()=>{
    const {byteRange}=await ranges;
    assert.deepEqual(byteRange(null,7),{start:0,end:6,status:200});
    for(const [header,start,end] of [['bytes=0-0',0,0],['bytes=2-4',2,4],
        ['bytes=6-',6,6],['bytes=-2',5,6],['bytes=-99',0,6],['Bytes=3-90',3,6]])
        assert.deepEqual(byteRange(header,7),{start,end,status:206});
});
test('unsupported, malformed, unsafe and unsatisfiable byte ranges',async()=>{
    const {byteRange}=await ranges;
    for(const header of ['','bytes=-','bytes=-0','bytes=4-1','bytes=7-','bytes=2-3,5-6',
        'items=0-1','bytes=2x-','bytes=-1.5','bytes=0-9007199254740992'])
        assert.equal(byteRange(header,7),null);
    for(const size of [0,-1,Infinity,Number.MAX_SAFE_INTEGER+1,0.5])
        assert.equal(byteRange(null,size),null);
});
