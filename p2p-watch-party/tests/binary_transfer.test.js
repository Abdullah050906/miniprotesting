const test = require('node:test');
const assert = require('node:assert/strict');
const transfer = import('../public/js/binary-transfer.js');

test('metadata and chunk bounds, including short tail', async () => {
    const {prepareFile, validMetadata, lengthAt, CHUNK_SIZE, MAX_SIZE} = await transfer;
    assert.equal(CHUNK_SIZE, 65536);
    const {meta, hashes} = await prepareFile(new File([new Uint8Array(65537)], 'x.bin'));
    assert.equal(hashes.length, 2);
    assert.equal(lengthAt(meta,0),65536);
    assert.equal(lengthAt(meta,1),1);
    for (const i of [-1,2,'0',0.5,NaN]) assert.equal(lengthAt(meta,i),0);
    for (const patch of [{size:0},{size:1.1},{size:MAX_SIZE+1},{name:''},{type:'text/html'},
        {chunkSize:16384},{mediaId:null},{totalChunks:3},{size:'65537'}])
        assert.equal(validMetadata({...meta,...patch}),false);
    await assert.rejects(prepareFile(new File([], 'empty.bin')));
});

test('segmentation, stale requests, wrong identity, overlong and incomplete data', async () => {
    const {frames,receiveFrame,prepareFile} = await transfer;
    const source = new Uint8Array(65536).fill(99);
    const {meta,hashes} = await prepareFile(new File([source], 'x.bin'));
    const msg = {mediaId:meta.mediaId, index:0, requestId:4};
    const pending = new Map([[0,{requestId:4,offset:0}]]);
    const receive = data => receiveFrame(meta,hashes,pending,data);
    for (const patch of [{mediaId:crypto.randomUUID()}, {index:1}, {requestId:3}])
        assert.equal(await receive(frames({...msg,...patch},source.buffer,16384)[0]),undefined);
    assert.equal(pending.get(0).offset,0);
    const parts = frames(msg,source.buffer,16384);
    assert.ok(parts.every(p => p.byteLength <= 16384));
    assert.equal(await receive(parts[1]),undefined);
    for (const part of parts.slice(0,-1)) assert.equal(await receive(part),undefined);
    const last = parts.at(-1);
    const oversized = new Uint8Array(last.byteLength+1);
    oversized.set(new Uint8Array(last));
    assert.equal(await receive(oversized.buffer),undefined);
    const result = await receive(last);
    assert.deepEqual(new Uint8Array(result.buffer),source);
    assert.equal(await receive(last),undefined);
});

test('corrupt chunk and expired verification cannot commit', async () => {
    const {frames,receiveFrame,prepareFile} = await transfer;
    const {meta,hashes} = await prepareFile(new File(['abc'],'x.bin'));
    const [bad] = frames({...meta,requestId:1,index:0},new Uint8Array(3).buffer,16384);
    const pending = new Map([[0,{requestId:1,offset:0}]]);
    assert.equal((await receiveFrame(meta,hashes,pending,bad)).buffer,null);
    pending.set(0,{requestId:1,offset:0});
    const result = receiveFrame(meta,hashes,pending,bad);
    pending.clear();
    assert.equal(await result,undefined);
});

test('bulk queue enforces byte and item caps, drains in order and cancels on close', async () => {
    const {BulkQueue} = await transfer;
    const sent = [];
    const channel = {readyState:'open', bufferedAmount:1048576, send(data){sent.push(data)}};
    const queue = new BulkQueue(channel,65536,assert.fail);
    const part = new ArrayBuffer(65536);
    for (let i=0;i<32;i++) assert.ok(queue.enqueue([part]));
    assert.equal(queue.send('overflow'),false);
    assert.equal(sent.length,0);
    channel.bufferedAmount = channel.bufferedAmountLowThreshold;
    channel.onbufferedamountlow();
    assert.equal(sent.length,32);
    assert.equal(queue.bytes,0);
    channel.bufferedAmount = 1048576;
    for (let i=0;i<1024;i++) assert.ok(queue.send(i));
    assert.equal(queue.send(1024),false);
    queue.close();
    assert.equal(queue.bytes,0);
    assert.equal(queue.items.length,0);
    assert.equal(queue.send('closed'),false);
});
