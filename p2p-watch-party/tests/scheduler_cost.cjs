const {pathToFileURL}=require('node:url');
const path=require('node:path');
(async()=>{
    const {ChunkScheduler}=await import(pathToFileURL(path.resolve(process.argv[2]||'public/js/chunk-scheduler.js')));
    const scheduler=new ChunkScheduler();
    const total=15273;
    const sources=['host','b','c'].map(peerId=>({peerId,hasChunks:new Set(),inflight:new Map(),windowSize:12}));
    let checks=0;
    const verified=new Set();
    const opts={total,cursor:0,wanted:[],urgent:[],guests:['a','b','c'],self:'a',sources,
        hostId:'host',eligible:i=>{checks++;return !verified.has(i)},deadlines:{band:12,end:0}};
    const start=performance.now();
    for(let i=0;i<total;i++){
        for(const [j,p] of sources.entries())if(!j || i%3===j){
            p.hasChunks.add(i);
            scheduler.offer?.(p,i);
        }
    }
    const build=performance.now()-start;
    const samples=[];
    for(let n=0;n<500;n++){
        const t=performance.now();
        const [first]=scheduler.videoOrder(opts);
        verified.add(first);
        scheduler.complete?.(first);
        samples.push(performance.now()-t);
    }
    console.log({build,checks,unique:verified.size,mean:samples.reduce((a,b)=>a+b,0)/500,
        p95:samples.sort((a,b)=>a-b)[474]});
})();
