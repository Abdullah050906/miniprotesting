// Temporary, page-owned overflow for verified MP4 pieces. IndexedDB never
// stores the key. Losing the page makes even an orphaned database unreadable.
const prefix='watch-temporary-media-v1-';

async function reap() {
    if (!indexedDB.databases || !navigator.locks) return;
    for (const {name} of await indexedDB.databases()) {
        if (!name?.startsWith(prefix)) continue;
        await navigator.locks.request(name,{ifAvailable:true},lock=>{
            if (lock) indexedDB.deleteDatabase(name);
        });
    }
}

export class PieceCache {
    constructor() {
        this.name=prefix+crypto.randomUUID();
        this.key=crypto.subtle.generateKey({name:'AES-GCM',length:128},false,['encrypt','decrypt']);
        this.ready=this.open();
        // An unavailable storage backend is reported on the first spill.
        this.ready.catch(()=>{});
    }

    async open() {
        if (!globalThis.indexedDB || !navigator.locks) throw Error('Temporary storage unavailable');
        reap().catch(error=>console.warn('Temporary storage cleanup failed',error.name));
        const held=new Promise(resolve=>{this.release=resolve});
        return new Promise((resolve,reject)=>{
            navigator.locks.request(this.name,async()=>{
                if (this.closed) return reject(Error('Expired media'));
                const req=indexedDB.open(this.name,1);
                req.onupgradeneeded=()=>req.result.createObjectStore('pieces');
                req.onerror=()=>{reject(req.error);this.release()};
                req.onsuccess=()=>{
                    if (this.closed) {
                        req.result.close();
                        reject(Error('Expired media'));
                    } else resolve(req.result);
                };
                await held;
                indexedDB.deleteDatabase(this.name);
            }).catch(reject);
        });
    }

    async writeBatch(entries) {
        const [db,key]=await Promise.all([this.ready,this.key]);
        const records=await Promise.all(entries.map(async ([index,bytes])=>{
            const iv=crypto.getRandomValues(new Uint8Array(12));
            const body=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes);
            return {index,iv,body};
        }));
        if (this.closed) throw Error('Expired media');
        await new Promise((resolve,reject)=>{
            const tx=db.transaction('pieces','readwrite',{durability:'relaxed'});
            tx.oncomplete=resolve;
            tx.onabort=()=>reject(tx.error || Error('Temporary write aborted'));
            const store=tx.objectStore('pieces');
            for (const {index,iv,body} of records) store.put({iv,body},index);
        });
    }

    async read(index) {
        const [db,key]=await Promise.all([this.ready,this.key]);
        const record=await new Promise((resolve,reject)=>{
            const req=db.transaction('pieces').objectStore('pieces').get(index);
            req.onsuccess=()=>resolve(req.result);
            req.onerror=()=>reject(req.error);
        });
        if (!record) throw Error('Missing temporary piece');
        return crypto.subtle.decrypt({name:'AES-GCM',iv:record.iv},key,record.body);
    }

    close() {
        this.closed=true;
        this.ready.then(db=>db.close(),()=>{});
        this.release?.();
    }
}
