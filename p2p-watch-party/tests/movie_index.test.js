const test = require('node:test');
const assert = require('node:assert/strict');

function box(name, length, extended=false) {
    const b = Buffer.alloc(length);
    b.writeUInt32BE(extended ? 1 : length);
    b.write(name,4);
    if (extended) b.writeBigUInt64BE(BigInt(length),8);
    return b;
}

test('movie index can follow a large extended-size mdat without reading the payload',async()=>{
    const {movieIndex}=await import('../public/js/player-stream.js');
    const media=box('mdat',5*1024*1024,true);
    const source=new Blob([media,box('moov',100)]);
    const reads=[];
    const file={size:source.size,slice(a,b){reads.push(b-a);return source.slice(a,b)}};
    assert.deepEqual(await movieIndex(file,new AbortController().signal),{offset:media.length,size:100});
    assert.deepEqual(reads,[16,16]);
});

test('reject truncated, missing and fragmented indexes and invalid remote offsets',async()=>{
    const {movieIndex}=await import('../public/js/player-stream.js');
    const {validMetadata,prepareFile}=await import('../public/js/binary-transfer.js');
    for(const data of [[box('mdat',8)], [box('moov',10),box('mdat',12).subarray(0,9)],
        [box('moov',8),box('moof',8),box('mdat',8)]])
        await assert.rejects(movieIndex(new Blob(data),new AbortController().signal),/Unsupported format/);
    const {meta}=await prepareFile(new File([box('moov',12),box('mdat',8)],'sample.mp4'));
    assert.ok(validMetadata({...meta,movie:{offset:0,size:12}}));
    for(const movie of [null,{}, {offset:-1,size:10},{offset:1,size:20},{offset:0,size:0}])
        assert.equal(validMetadata({...meta,movie}),false);
});
