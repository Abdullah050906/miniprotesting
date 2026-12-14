// Runs in each disposable page before joining. Wrappers delegate to the real operations.
module.exports = async function observe(host) {
    const {ChunkScheduler}=await import('/js/chunk-scheduler.js');
    const {ChunkStore}=await import('/js/chunk-store.js');
    const {BulkQueue,HostReader}=await import('/js/binary-transfer.js');
    const now=()=>performance.now();
    const m=window.stages={};
    const {TelemetryStore}=await import('/js/telemetry.js');
    const add=TelemetryStore.prototype.add;
    TelemetryStore.prototype.add=function(entry) {
        if (!host && entry.routes?.startsWith('host/')) {
            const fields=entry.routes.split('/');
            m.timeouts=Number(fields[12]);
            m.retries=Number(fields[13]);
        }
        return add.call(this,entry);
    };
    function time(key,ms) {
        const t=m[key]??={n:0,total:0,max:0};
        t.n++;
        t.total+=ms;
        t.max=Math.max(t.max,ms);
    }
    new PerformanceObserver(list=>{
        for(const e of list.getEntries())time('longTask',e.duration);
    }).observe({type:'longtask'});
    function wrap(proto,name,key) {
        const fn=proto[name];
        proto[name]=function(...args){
            const start=now(),result=fn.apply(this,args);
            if(result?.then)result.then(()=>time(key,now()-start),()=>{});
            else time(key,now()-start);
            return result;
        };
    }
    wrap(ChunkScheduler.prototype,'videoOrder','rank');
    wrap(ChunkScheduler.prototype,'chooseSource','select');
    wrap(ChunkStore.prototype,'add','insert');
    if(HostReader)wrap(HostReader.prototype,'read','extract');
    const digest=crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest=async function(alg,b){
        const start=now(),result=await digest(alg,b);
        time(!host?'verify':b.byteLength>65536?'manifest':'hash',now()-start);
        return result;
    };
    const call=Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer=async function(){
        const start=now(),b=await call.call(this);
        time(m.publish?'uploadRead':'prepareRead',now()-start);
        return b;
    };
    const video=HTMLMediaElement.prototype;
    const src=Object.getOwnPropertyDescriptor(video,'src');
    Object.defineProperty(video,'src',{...src,set(value){
        if(host&&this!==localVideo&&value) {
            const start=now();
            this.addEventListener('loadeddata',()=>time('probe',now()-start),{once:true});
        }
        return src.set.call(this,value);
    }});
    const enqueue=BulkQueue.prototype.enqueue;
    BulkQueue.prototype.enqueue=function(parts,done){
        const start=now();
        if(typeof parts[0]==='string' && parts[0].includes('"HASHES"')){
            m.publish??=Date.now();m.lastPage=Date.now();
        }
        return enqueue.call(this,parts,done?()=>{time('queue',now()-start);done()}:done);
    };
    const requests=new Map(),partial=new Map();
    const send=RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send=function(data){
        if(this.label==='bulk-stream' && typeof data==='string' && data.includes('"REQUEST_CHUNK"')){
            const r=JSON.parse(data);
            requests.set(r.index,{start:now(),id:r.requestId});
        }
        const start=now();
        send.apply(this,arguments);
        if(typeof data!=='string'){
            time('send',now()-start);
            m.sentAt=(m.sentAt||0)+performance.timeOrigin+start;
        }
    };
    const proto=RTCDataChannel.prototype;
    const prop=Object.getOwnPropertyDescriptor(proto,'onmessage');
    Object.defineProperty(proto,'onmessage',{...prop,set(fn){
        if(this.label!=='bulk-stream'||!fn)return prop.set.call(this,fn);
        prop.set.call(this,function(event){
            const data=event.data,start=now();
            if(typeof data==='string'){
                if(data.includes('"METADATA"'))m.metaRx=Date.now();
                if(data.includes('"HASHES"'))m.lastPageRx=Date.now();
                return fn.call(this,event);
            }
            const result=fn.call(this,event);
            time('receiveSync',now()-start);
            m.receivedAt=(m.receivedAt||0)+performance.timeOrigin+start;
            const v=new DataView(data),i=v.getUint32(40),r=requests.get(i);
            if(!r||r.id!==v.getUint32(36))return result;
            if(!v.getUint32(44)){
                time('firstSegment',start-r.start);
                partial.set(i,start);
                m.peakPartial=Math.max(m.peakPartial||0,partial.size);
            }
            if(v.getUint32(44)+data.byteLength-48===Math.min(65536,window.fileBytes-i*65536)){
                time('assembly',start-partial.get(i));partial.delete(i);
                result.then(()=>time('request',now()-r.start));
            }
            return result;
        });
    }});
    const ports=new WeakMap(),post=MessagePort.prototype.postMessage;
    navigator.serviceWorker.addEventListener('message',e=>{
        if(e.data?.type==='STREAM_READ' && e.ports[0])ports.set(e.ports[0],now());
    },true);
    MessagePort.prototype.postMessage=function(...args){
        const result=post.apply(this,args);
        if(ports.has(this))time('pageReply',now()-ports.get(this));
        return result;
    };
};
