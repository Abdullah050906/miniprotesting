// Launch two disposable local Chrome profiles. CHROME_PATH overrides Windows default.
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {server,wss} = require('../server/index');
const browsers = [];
async function chrome() {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'bulk-test-'));
    const proc = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        ['--user-data-dir=' + dir, '--remote-debugging-port=0','--headless=new','--no-first-run',
         '--disable-background-timer-throttling','--disable-renderer-backgrounding','about:blank'],
        {windowsHide:true, stdio:'ignore'});
    proc.on('error', console.error);
    const browser = {dir,proc};
    browsers.push(browser);
    const file = path.join(dir,'DevToolsActivePort');
    for (let i=0;i<150;i++) {
        if (fs.existsSync(file)) {
            const port = fs.readFileSync(file,'utf8').split(/\s/)[0];
            const url = 'http://127.0.0.1:' + port;
            const version = await (await fetch(url+'/json/version')).json();
            console.log(version.Browser, url);
            browser.ws = version.webSocketDebuggerUrl;
            return url;
        }
        await delay(100);
    }
    throw Error('Chrome startup failed');
}
async function main() {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const target = process.argv.includes('--progressive') && process.env.PLAYBACK_ORIGIN;
    const args = [target || 'http://127.0.0.1:'+server.address().port, await chrome(), await chrome()];
    const suite=['soak','startup','progressive','sync','large','eight','swarm'].find(s=>process.argv.includes('--'+s));
    if (suite==='swarm') args.push(await chrome(),await chrome());
    const tests=suite ? ['browser_'+suite+'.cjs'] : ['browser_binary.cjs','browser_rooms.cjs'];
    for (const test of tests) {
        const child = spawn(process.execPath,[path.join(__dirname,test),...args],
            {stdio:'inherit',windowsHide:true,timeout:suite==='soak'?2100000:420000});
        const [code] = await once(child,'exit');
        if (code !== 0) process.exitCode = 1;
    }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{
    for (const {ws,dir,proc} of browsers) {
        if (ws && proc.exitCode === null) {
            const client = new WebSocket(ws);
            client.onopen = () => client.send(JSON.stringify({id:1,method:'Browser.close'}));
            await Promise.race([once(proc,'exit'),delay(10000,undefined,{ref:false})]);
            client.close();
        }
        if (proc.exitCode === null && proc.pid) proc.kill();
        // Windows can hold the media cache open after Chrome exits.
        try {
            await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:300});
        } catch (error) {
            console.warn('Temporary Chrome profile cleanup failed',dir,error.code);
            process.exitCode=1;
        }
    }
    wss.close();
    server.close();
});
