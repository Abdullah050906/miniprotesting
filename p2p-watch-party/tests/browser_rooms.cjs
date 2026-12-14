/* Run against an empty test server and a dedicated Chrome debugging session. */
const assert = require('node:assert/strict');
const [origin, debuggerUrl] = process.argv.slice(2);
const tabs = [];
const errors = [];
const invites = new Map();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check) {
    for (let i = 0; i < 180; i++) {
        if (await check()) return;
        await delay(100);
    }
    throw Error('Timed out: ' + check);
}
async function tab(path = '/', pageOrigin = origin, debug = debuggerUrl) {
    const version = await (await fetch(debug + '/json/version')).json();
    const browser = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise(resolve => browser.onopen = resolve);
    let browserSeq = 0;
    async function control(method, params) {
        const id = ++browserSeq;
        return new Promise((resolve, reject) => {
            browser.onmessage = ({data}) => {
                const msg = JSON.parse(data);
                if (msg.id === id) msg.error ? reject(Error(msg.error.message)) : resolve(msg.result);
            };
            browser.send(JSON.stringify({id, method, params}));
        });
    }
    const {browserContextId} = process.env.DISK_PROFILE==='1' ? {} : await control('Target.createBrowserContext', {disposeOnDetach:true});
    await control('Browser.grantPermissions', {origin:pageOrigin, browserContextId, permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
    const {targetId} = await control('Target.createTarget', {url:'about:blank', browserContextId});
    const target = (await (await fetch(debug + '/json/list')).json()).find(t => t.id === targetId);
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(resolve => ws.onopen = resolve);
    let welcomed = false, clientId;
    const pending = new Map();
    let seq = 0;
    ws.onmessage = ({data}) => {
        const m = JSON.parse(data);
        if (m.method === "Network.webSocketFrameReceived" && m.params.response.payloadData.includes('"WELCOME"')) { welcomed = true; clientId = JSON.parse(m.params.response.payloadData).clientId; }
        if (m.id) pending.get(m.id)?.(m);
        if (m.method === 'Runtime.exceptionThrown' || (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') || (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')) errors.push(m.params);
    };
    async function call(method, params = {}) {
        const id = ++seq;
        const reply = new Promise(resolve => pending.set(id, resolve));
        ws.send(JSON.stringify({id, method, params}));
        const m = await reply;
        pending.delete(id);
        if (m.error) throw Error(m.error.message);
        return m.result;
    }
    const page = {
        call, identity: () => clientId,
        denyClipboardWrite: () => control('Browser.setPermission', {
            permission:{name:'clipboard-write'}, setting:'denied', origin:pageOrigin, browserContextId
        }),
        async read(expression, userGesture = false) {
            const r = await call('Runtime.evaluate', {expression, userGesture, awaitPromise:true, returnByValue:true});
            if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
            return r.result.value;
        },
        async click(id) {
            await call('Page.bringToFront');
            const point = await page.read(`(() => {
                const el = document.getElementById(${JSON.stringify(id)});
                el.scrollIntoView({block:'center'});
                const r = el.getBoundingClientRect(), x = r.x + r.width/2, y = r.y + r.height/2;
                if (el.disabled || !el.contains(document.elementFromPoint(x, y))) throw Error('Button unreachable: ' + el.id);
                return {x, y};
            })()`);
            for (const type of ['mousePressed', 'mouseReleased']) {
                await call('Input.dispatchMouseEvent', {type, ...point, button:'left', clickCount:1});
            }
        },
        async navigate(next = path) {
            welcomed = false;
            await call('Page.navigate', {url:new URL(next, pageOrigin).href});
            await waitFor(() => welcomed);
            await waitFor(() => page.read("typeof document.querySelector('#hostBtn')?.onclick === 'function'"));
        },
        async join(room, name, role) {
            const key = room.trim().toLowerCase() || 'alpha-room';
            if (role === 'guest' && invites.has(key)) {
                const link = new URL(invites.get(key));
                await page.read("history.replaceState(null, '', " + JSON.stringify(link.pathname + link.search + link.hash) + ')');
            }
            await page.read('roomIdInput.value=' + JSON.stringify(room) + ';displayNameInput.value=' + JSON.stringify(name) + ';', true);
            await page.click(role + 'Btn');
            await waitFor(() => welcomed);
            await waitFor(() => page.read("roomDisplay.textContent.includes('(')"));
            if (role === 'host') {
                await page.call('Page.bringToFront');
                await page.read("navigator.clipboard.writeText('')", true);
                await page.click('copyRoomBtn');
                await waitFor(async () => {
                    const link = await page.read('navigator.clipboard.readText()', true);
                    if (!link.includes('#invite=') || new URL(link).searchParams.get('room') !== key) return false;
                    if (await page.read('inviteLink.value') !== link) return false;
                    invites.set(key, link);
                    return true;
                });
                await page.click('closeInviteBtn');
            }
            return page.read('roomDisplay.textContent');
        },
        rows: () => page.read("Array.from(document.querySelectorAll('#peerTableBody tr')).filter(r=>r.cells.length > 1).map(r=>r.cells[0].textContent)"),
        async close() {
            if (!ws || ws.readyState !== 1) return;
            ws.close();
            if(browserContextId)await control('Target.disposeBrowserContext', {browserContextId});
            else await control('Target.closeTarget',{targetId});
            browser.close();
        }
    };
    tabs.push(page);
    await call('Runtime.enable');
    await call('Log.enable');
    await call('Network.enable');
    await call('Page.enable');
    await call('Page.addScriptToEvaluateOnNewDocument', {source:
        "window.WebSocket = class extends WebSocket { constructor(...args) { super(...args); window.roomSocket = this; } }"});
    await page.navigate();
    return page;
}
async function checkIncompatibleServer() {
    const express = require('express');
    const { WebSocketServer } = require('ws');
    const app = express();
    app.use(express.static(require('node:path').join(__dirname, '..', 'public')));
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    const sockets = new WebSocketServer({server});
    sockets.on('connection', socket => socket.send(JSON.stringify({type:'WELCOME', clientId:'legacy'})));
    try {
        const page = await tab('/', 'http://127.0.0.1:' + server.address().port);
        await waitFor(() => page.read("roomError.textContent.includes('incompatible')"));
        assert.equal(await page.read('hostBtn.disabled && guestBtn.disabled'), true);
        await page.close();
    } finally {
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
        server.close();
    }
}
async function main() {
    await checkIncompatibleServer();
    const status = async () => (await (await fetch(origin + '/api/status')).json()).rooms;
    assert.equal((await status()).length, 0);
    const a = await tab(), b = await tab('/?room=MiXeD'), c = await tab(), d = await tab();
    assert.match(await a.read('document.title'), /Watch Party/);
    assert.equal(await b.read('roomIdInput.value'), 'MiXeD');
    assert.equal(await a.join(' Mixed ', 'Alice', 'host'), 'Room: mixed (Host)');
    await b.read("guestBtn.click()", true);
    await waitFor(() => b.read("roomError.textContent.includes('Ask the host to click Share Room') && !roomSetupModal.classList.contains('hidden')"));
    await a.denyClipboardWrite();
    await a.click('copyRoomBtn');
    await waitFor(() => a.read("shareDialog.open && inviteStatus.textContent.includes('manually')"));
    await a.click('copyInviteBtn');
    const manualInvite = await a.read('inviteLink.value');
    assert.ok(manualInvite === invites.get('mixed'), 'Manual copy should expose the full current room invite');
    await a.click('closeInviteBtn');
    await b.navigate(manualInvite);
    assert.equal(await b.read('roomIdInput.value'), 'mixed');
    await b.read("displayNameInput.value = 'Bob'");
    await b.click('guestBtn');
    await waitFor(() => b.read("roomDisplay.textContent === 'Room: mixed (Guest)'"));
    await c.join('mixed', 'Guest <b>Two</b>', 'guest');
    await d.read("roomIdInput.value='mixed'");
    await d.click('hostBtn');
    await waitFor(() => d.read("roomError.textContent === 'ROOM EXISTS'"));
    await d.read("roomIdInput.value=''");
    await d.click('hostBtn');
    await waitFor(() => d.read("roomDisplay.textContent.endsWith('(Host)') && roomSetupModal.classList.contains('hidden')"));
    assert.ok((await status()).some(room => room.hostId === d.identity() && room.roomId !== 'mixed'));
    await waitFor(async () => (await a.rows()).length === 2);
    assert.deepEqual(await a.rows(), ['Bob (guest)', 'Guest <b>Two</b> (guest)']);
    assert.deepEqual(await d.rows(), []);
    await a.read("chatInput.value = 'room-only-message'");
    await a.click('sendChatBtn');
    await waitFor(() => b.read("chatMessages.textContent.includes('room-only-message')"));
    assert.equal(await d.read("chatMessages.textContent.includes('room-only-message')"), false);
    const guestId = c.identity();
    await c.read('roomSocket.close()');
    await waitFor(() => c.identity() !== guestId && c.read("roomDisplay.textContent === 'Room: mixed (Guest)'"));
    await waitFor(async () => (await a.rows()).length === 2);
    const hostId = a.identity();
    await a.navigate();
    await waitFor(() => a.read("roomDisplay.textContent === 'Room: mixed (Guest)'"));
    assert.notEqual(a.identity(), hostId);
    assert.equal(await a.read("hostControls.classList.contains('hidden')"), true);
    assert.match(await b.read('roomDisplay.textContent'), /Host/);
    await waitFor(async () => (await b.rows()).length === 2);
    await b.close();
    await waitFor(() => c.read("roomDisplay.textContent.includes('Promoted')"));
    for (const tab of [a,c,d]) {
        await tab.click('leaveRoomBtn');
        await waitFor(() => tab.read("!roomSetupModal.classList.contains('hidden')"));
    }
    await waitFor(async () => (await status()).length === 0);
    assert.deepEqual(errors, []);
    console.log('Cleanup passed. Browser errors', JSON.stringify(errors));
}
module.exports = { tab, tabs, waitFor, delay, errors };
if (require.main === module) main().catch(e => {console.error(e);process.exitCode=1}).finally(async () => {for (const t of tabs) await t.close()});
