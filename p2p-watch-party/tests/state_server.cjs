const {server,wss,shutdown}=require('../server/index');
server.listen(0,'127.0.0.1',()=>process.send(server.address().port));
process.once('message',()=>{
    wss.once('close',()=>process.disconnect());
    shutdown();
});
