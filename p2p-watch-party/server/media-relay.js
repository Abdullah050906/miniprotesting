// Run in a separate process on its own loopback port and Cloudflare tunnel.
// There is no routing by client-supplied room name, peer ID or destination.
const http=require('node:http');
const {WebSocketServer}=require('ws');
const {signingKey,verifyTicket}=require('./relay-tickets');

function startRelay(port,secret,origin) {
    const key=signingKey(secret);
    if (!origin || new URL(origin).origin!==origin) throw Error('Set WATCH_APP_ORIGIN to the exact app origin');
    const pairs=new Map(), used=new Map();
    const server=http.createServer((req,res)=>{
        res.writeHead(req.url==='/health'?200:404);
        res.end();
    });
    const wss=new WebSocketServer({server,maxPayload:16384+17,perMessageDeflate:false,path:'/',
        verifyClient:info=>info.origin===origin && wss.clients.size<128});
    function end(group) {
        if (!pairs.delete(group.id)) return;
        clearTimeout(group.timeout);
        for (const socket of group.sockets) socket?.terminate();
    }
    wss.on('connection',ws=>{
        let group,slot,bytes=0,count=0,start=Date.now();
        const timeout=setTimeout(()=>ws.terminate(),5000);
        ws.alive=true;
        ws.on('pong',()=>{ws.alive=true});
        ws.on('error',()=>ws.terminate());
        ws.on('close',()=>{
            clearTimeout(timeout);
            if (group) end(group);
        });
        ws.on('message',(data,binary)=>{
            if (!group) {
                if (binary || data.length>128) return ws.terminate();
                const ticket=data.toString();
                const auth=verifyTicket(key,ticket);
                if (!auth || used.has(ticket) || used.size>=2048) return ws.terminate();
                used.set(ticket,auth.expiry);
                clearTimeout(timeout);
                slot=auth.slot;
                group=pairs.get(auth.pair);
                if (!group) {
                    group={id:auth.pair,sockets:[],ready:false};
                    pairs.set(group.id,group);
                    group.timeout=setTimeout(()=>end(group),12000);
                }
                group.sockets[slot]=ws;
                if (group.sockets.filter(s=>s?.readyState===1).length===4) {
                    clearTimeout(group.timeout);
                    group.ready=true;
                    for (const s of group.sockets) s.send('READY');
                }
                return;
            }
            // Slots 0/2 are the two bulk endpoints. Slots 1/3 carry control and sync.
            const destination=group.sockets[slot^2];
            if (Date.now()-start>=1000) {start=Date.now();bytes=count=0}
            bytes+=data.length;
            if (!group.ready || !binary || data.length<17 || destination?.readyState!==1 ||
                destination.bufferedAmount+data.length>2097152 || bytes>16777216 || ++count>4096)
                return end(group);
            destination.send(data,{binary:true});
        });
    });
    const maintenance=setInterval(()=>{
        for (const [ticket,expiry] of used) if (expiry<=Date.now()) used.delete(ticket);
        for (const ws of wss.clients) {
            if (!ws.alive) ws.terminate();
            else if (ws.readyState===1) {ws.alive=false;ws.ping()}
        }
    },15000);
    maintenance.unref();
    wss.on('close',()=>clearInterval(maintenance));
    server.listen(port,'127.0.0.1');
    return {server,wss};
}

if (require.main===module) {
    const {server}=startRelay(Number(process.env.WATCH_RELAY_PORT||31765),
        process.env.WATCH_RELAY_SECRET,process.env.WATCH_APP_ORIGIN);
    server.once('listening',()=>process.send?.({port:server.address().port}));
    process.on('disconnect',()=>process.exit(0));
}
module.exports={startRelay};
