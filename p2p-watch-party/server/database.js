const SQLite = require('better-sqlite3');
const {createHash,randomUUID} = require('node:crypto');
const {mkdirSync} = require('node:fs');
const path = require('node:path');
const verifier = token => createHash('sha256').update(token).digest('hex');
const DAY = 86400000;

// A vector is a partial order. Keep all concurrent maxima so a later
// causal successor can retire one sibling without retiring unrelated ones.
function dominates(a,b) {
    return Object.entries(b).every(([id,n]) => (a[id] ?? 0) >= n);
}
function reconcile(candidates,incoming) {
    const {vector,author,stamp}=incoming;
    if (!vector || !Object.hasOwn(vector,author) || !Number.isSafeInteger(stamp) || stamp<0 ||
        Object.entries(vector).some(([key,n])=>!/^peer_[\w-]{1,80}$/.test(key) || !Number.isSafeInteger(n) || n<1))
        throw Error('Invalid metadata version');
    for (const old of candidates) {
        if (old.author===author && old.vector[author]===vector[author] &&
            (!dominates(vector,old.vector) || !dominates(old.vector,vector) ||
             old.stamp!==stamp || JSON.stringify(old.value)!==JSON.stringify(incoming.value)))
            throw Error('Conflicting author counter');
        if (dominates(old.vector,vector)) return candidates;
    }
    const next=candidates.filter(old=>!dominates(vector,old.vector));
    next.push(incoming);
    return next.sort((a,b)=>b.stamp-a.stamp || (a.author>b.author?-1:1));
}

class Repository {
    constructor(filename=':memory:') {
        if (filename!==':memory:') mkdirSync(path.dirname(filename),{recursive:true});
        const db=this.db=new SQLite(filename,{timeout:1000});
        db.pragma('foreign_keys = ON');
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = FULL');
        db.transaction(()=>{
            const version=db.pragma('user_version',{simple:true});
            if (version>1) throw Error('Unsupported database version');
            if (!version) db.exec(`
                CREATE TABLE rooms(
                    generation TEXT PRIMARY KEY, name TEXT NOT NULL, expires INTEGER NOT NULL,
                    closed INTEGER NOT NULL, version INTEGER NOT NULL, snapshot TEXT NOT NULL, revision INTEGER NOT NULL);
                CREATE UNIQUE INDEX live_name ON rooms(name) WHERE closed=0;
                CREATE TABLE events(
                    ordinal INTEGER PRIMARY KEY, generation TEXT REFERENCES rooms ON DELETE CASCADE,
                    peer TEXT NOT NULL, eventId TEXT NOT NULL, kind TEXT NOT NULL,
                    at INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(generation,peer,eventId));
                CREATE TABLE diagnostics(
                    generation TEXT REFERENCES rooms ON DELETE CASCADE, media TEXT, peer TEXT, kind TEXT,
                    sequence INTEGER NOT NULL, firstAt INTEGER, lastAt INTEGER, body TEXT,
                    PRIMARY KEY(generation,media,peer,kind));
                CREATE TABLE metadata(
                    generation TEXT REFERENCES rooms ON DELETE CASCADE, field TEXT, siblings TEXT NOT NULL,
                    PRIMARY KEY(generation,field));
                PRAGMA user_version=1;
            `);
        }).immediate();
        this.insert=db.prepare('INSERT INTO events(generation,peer,eventId,kind,at,body) VALUES(?,?,?,?,?,?)');
        this.find=db.prepare('SELECT kind,body FROM events WHERE generation=? AND peer=? AND eventId=?');
        this.save=db.prepare(`INSERT INTO rooms VALUES(?,?,?,?,?,?,?) ON CONFLICT(generation) DO UPDATE SET
            expires=excluded.expires,closed=excluded.closed,version=excluded.version,snapshot=excluded.snapshot,
            revision=excluded.revision
            WHERE rooms.version<=excluded.version AND rooms.closed=0 AND rooms.revision=excluded.revision-1`);
        this.put=db.prepare(`INSERT INTO diagnostics VALUES(?,?,?,?,?,?,?,?)
            ON CONFLICT DO UPDATE SET sequence=excluded.sequence,firstAt=excluded.firstAt,
            lastAt=excluded.lastAt,body=excluded.body WHERE excluded.sequence>diagnostics.sequence`);
        this.writes=0;
    }

    // Only internal mergeable metadata uses this API. No client can submit a
    // vector for another peer or resolve a control or membership conflict.
    merge(generation,field,incoming) {
        return this.db.transaction(()=>{
            const row=this.db.prepare('SELECT siblings FROM metadata WHERE generation=? AND field=?').get(generation,field);
            const old=row ? JSON.parse(row.siblings) : [];
            const next=reconcile(old,incoming);
            if (next!==old) this.db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?,?)')
                .run(generation,field,JSON.stringify(next));
            return next[0];
        }).immediate();
    }

    commit(room,events,closed=false) {
        const {generation,roomId,version,createdAt,hostId,hostEpoch,mediaActive,media,control}=room;
        const members=Array.from(room.peers.values(),p=>({id:p.clientId,name:p.displayName,
            role:p.role,proof:verifier(p.resumeToken)}));
        const revision=(room.revision??0)+1;
        const snapshot=JSON.stringify({revision,generation,roomId,version,createdAt,hostId,hostEpoch,
            mediaActive,media,control,members,detached:[...room.resumes].map(([proof,r])=>[proof,r.until])});
        const now=Date.now();
        this.db.transaction(()=>{
            const result=this.save.run(generation,roomId,closed?now+DAY:
                (members.length?now+DAY:Math.max(now,...[...room.resumes.values()].map(r=>r.until))),
                Number(closed),version,snapshot,revision);
            if (!result.changes) throw Error('Stale room version');
            for (const event of events) this.append(room,event);
        }).immediate();
        room.revision=revision;
    }

    append(room,{kind,peer='server',id=randomUUID(),body={}}) {
        this.insert.run(room.generation,peer,id,kind,Date.now(),JSON.stringify(body));
    }
    recover(now=Date.now()) {
        this.prune(now);
        return this.db.prepare('SELECT snapshot FROM rooms WHERE closed=0 AND expires>?').all(now)
            .map(row=>JSON.parse(row.snapshot));
    }
    maintain(now=Date.now()) {
        this.db.transaction(()=>{
            this.db.prepare("UPDATE rooms SET expires=? WHERE closed=0 AND expires<? AND json_array_length(snapshot,'$.members')>0")
                .run(now+DAY,now+DAY/2);
            this.db.prepare('DELETE FROM rooms WHERE closed=1 AND expires<=?').run(now);
        }).immediate();
    }
    prune(now=Date.now()) {
        this.db.prepare('DELETE FROM rooms WHERE expires<=?').run(now);
    }
    diagnostics(batch) {
        const accepted=this.db.transaction(()=>batch.filter(d=>this.put.run(d.generation,d.mediaId,d.peerId,
            d.type,d.sequence,d.firstAt,d.lastAt,JSON.stringify(d.value)).changes)).immediate();
        this.writes+=accepted.length;
        return accepted;
    }
    close(){this.db.close()}
}

// Compatibility for callers of the old test adapter. Production uses Repository.
class InMemoryDatabase extends Map {}
module.exports={Repository,verifier,InMemoryDatabase,reconcile};
