// Usage: node tests/browser_binary.cjs <origin> <host-debug-origin> <guest-debug-origin>
const assert = require('node:assert/strict');
const {tab, tabs, errors, waitFor, delay} = require('./browser_rooms.cjs');
const [origin, hostDebug, guestDebug] = process.argv.slice(2);

async function main() {
    assert.ok(guestDebug && guestDebug !== hostDebug, 'Use independent Chrome instances');
    const host = await tab();
    const guest = await tab('/', origin, guestDebug);
    const room = 'binary-' + Date.now();
    await host.read(`(() => {
        const send = RTCDataChannel.prototype.send;
        window.stats = {delayed:0, duplicate:0, corrupt:0, stale:0, sent:0};
        RTCDataChannel.prototype.send = function(data) {
            if (this.label === 'bulk-stream' && data instanceof ArrayBuffer) {
                window.bulk = this;
                if (new DataView(data).getUint32(44) === 0) stats.sent++;
                const index = new DataView(data).getUint32(40);
                if (window.inject && index === 0 && !stats.delayed) {
                    stats.delayed++;
                    setTimeout(() => {send.call(this, data); stats.stale++}, 6800);
                    return;
                }
                if (window.inject && index === 1 && !stats.corrupt) {
                    stats.corrupt++;
                    const bad = data.slice(0);
                    new Uint8Array(bad)[48] ^= 1;
                    return send.call(this,bad);
                }
                if (window.inject && index === 2 && !stats.duplicate) {
                    stats.duplicate++;
                    send.call(this,data);
                }
            }
            return send.call(this,data);
        };
    })()`);
    await guest.read(`(async () => {
        const {ChunkStore} = await import('/js/chunk-store.js');
        const add = ChunkStore.prototype.add;
        window.writes = [];
        ChunkStore.prototype.add = function(i, bytes) {
            window.received = this;
            writes.push(i);
            return add.call(this, i, bytes);
        };
        const send = RTCDataChannel.prototype.send;
        window.requests = [];
        RTCDataChannel.prototype.send = function(data) {
            if (this.label === 'bulk-stream' && typeof data === 'string') {
                const msg = JSON.parse(data);
                if (msg.type === 'REQUEST_CHUNK') {
                    requests.push(msg.index);
                    if (msg.index === 2) send.call(this,data);
                }
            }
            return send.call(this,data);
        };
    })()`);
    await host.join(room, 'Source', 'host');
    await guest.join(room, 'Receiver', 'guest');
    for (const size of [17, 65536, 3 * 65536 + 11, 16 * 1024 * 1024 + 37]) {
        const count = Math.ceil(size / 65536);
        await guest.read('writes.length = requests.length = 0');
        const before = await host.read('stats.sent');
        const original = await host.read(`(async () => {
            window.inject = ${count === 4};
            const bytes = new Uint8Array(${size});
            for (let i=0; i<bytes.length; i+=65536) crypto.getRandomValues(bytes.subarray(i,i+65536));
            const dt = new DataTransfer();
            dt.items.add(new File([bytes], 'sample.bin', {type:'application/octet-stream'}));
            videoFilePicker.files = dt.files;
            videoFilePicker.dispatchEvent(new Event('change'));
            return (await import('/js/binary-transfer.js')).sha256(bytes);
        })()`);
        await waitFor(() => guest.read('writes.length >= ' + count));
        if (count === 4) {
            await waitFor(() => host.read('stats.stale === 1'));
            await delay(250);
            const req = await guest.read('requests');
            assert.equal(req.filter(i => i === 0).length, 2);
            assert.equal(req.filter(i => i === 1).length, 2);
            assert.equal(req.filter(i => i === 2).length, 1);
            assert.equal(await host.read('stats.sent') - before, count + 2);
            console.log('Faults', await host.read('stats'), 'requests', req);
        }
        assert.match(await guest.read('swarmStatsText.textContent'), /^Verified sample\.bin/);
        const result = await guest.read(`(async () => {
            const data = await new Blob(Array.from({length:received.size}, (_,i)=>received.get(i))).arrayBuffer();
            const digest = await crypto.subtle.digest('SHA-256', data);
            return {hash:Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join(''),
                size:data.byteLength, writes:writes.length, src:localVideo.currentSrc};
        })()`);
        assert.deepEqual(result, {hash:original, size, writes:count, src:''});
        console.log(size, 'bytes', count, 'chunks SHA-256 match', original);
        if (count === 4) {
            await host.read('window.oldBulk = bulk; bulk.close()');
            await waitFor(() => guest.read("peerTableBody.textContent.includes('open')"));
        }
    }
    assert.ok(await host.read("bulk !== oldBulk && bulk.ordered && bulk.maxRetransmits === null && bulk.readyState === 'open'"));
    for (const page of [guest, host]) {
        await page.click('leaveRoomBtn');
        await waitFor(() => page.read("!roomSetupModal.classList.contains('hidden')"));
    }
    await waitFor(async () => (await (await fetch(origin + '/api/status')).json()).totalRooms === 0);
    assert.deepEqual(errors, []);
}
main().catch(async error => {
    console.error(error, errors);
    for (const t of tabs) console.error(await t.read('[fileInfoText.textContent, swarmStatsText.textContent, peerTableBody.textContent, window.stats, window.requests?.length]'));
    process.exitCode = 1;
}).finally(async () => { for (const t of tabs) await t.close(); });
