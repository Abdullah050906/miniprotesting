"""Read completed observations without exporting PIDs or per-session identifiers."""
import pathlib,json,statistics as st,math,csv,sys
folder=pathlib.Path(sys.argv[1])
out=csv.writer(sys.stdout,lineterminator='\n')
out.writerow('run bytes metadata_ms piece_ms frame_ms piece_after_meta_ms frame_after_piece_ms frame25_after_first_ms complete_ms MBps frames observed_s stalls stall_ms seeks recovery_ms steady_mean_ms steady_p95_ms tx_B extra_B requests timeout_pct queue_B dc_B pending hot_peak backing_MB host_rss_MB guest_rss_MB last_guest_MB host_cpu_pct guest_cpu_pct probe_ms prepare_io_ms hash_ms digest_ms publish_ms pages_rx_ms extract_ms upload_io_ms rank_ms select_ms send_ms msg_count rx_sync_ms partial_peak queue_ms transit_ms first_segment_ms assembly_ms verification_ms request_ms insert_ms delayed_port_ms'.split())
for path in sorted(folder.glob('*.jsonl')):
    if path.stem.startswith('trial'):continue
    head,*rows=[json.loads(line) for line in path.read_text().splitlines() if line.strip()]
    if not rows or 'stages' not in rows[-1] or 'heaps' in rows[-1]:continue
    start=head['start']
    pairs=[r for r in rows if 'a' in r]
    row=pairs[-1]
    host,guest=rows[-1]['stages']
    a,b=row['a'],row['b']
    if not row['converged'] or b.get('rx')!=head['size']:continue
    def avg(w,key):
        d=w.get(key)
        return d['total']/d['n'] if d else ''
    drift=sorted(abs(r['drift']) for r in pairs if r['ms']>row['converged']-start+1000 and
        min(r['a']['ready'],r['b']['ready'])>=3 and not r['b']['paused'] and not r['b']['seeking'])
    rss=path.with_suffix('.rss')
    samples=[list(map(float,l.split())) for l in rss.read_text().splitlines()] if rss.exists() else []
    samples=[x for x in samples if x[0]<row['ms']]
    def cpu(i):
        return 1e5*sum(max(0,y[i]-x[i]) for x,y in zip(samples,samples[1:]))/(samples[-1][0]-samples[0][0])
    mem=[max(x[1] for x in samples)/1e6,max(x[3] for x in samples)/1e6,
        st.median(x[3] for x in samples[-6:])/1e6,cpu(2),cpu(4)] if len(samples)>1 else ['']*5
    sent=host['send']['n']
    transit=(guest['receivedAt']-host['sentAt'])/sent if guest['receiveSync']['n']==sent else ''
    fields=[path.stem,head['size'],a['metadata']-start,b['firstChunk']-start,b['first']-start,
        b['firstChunk']-a['metadata'],b['first']-b['firstChunk'],b['stable']-b['first'],b['complete']-start,
        b['rx']/1000/(b['complete']-b['firstChunk']),b['frames'],(b['at']-b['playing'])/1000,b['stalls'],
        b['stallMs'],b['seeks'],row['converged']-row['inject'],st.mean(drift),drift[math.ceil(.95*len(drift))-1],
        a['tx'],a['tx']-b['rx'],b['requests'],100*guest['timeouts']/b['requests'] if 'timeouts' in guest else
        (0 if b['requests']==math.ceil(b['rx']/65536) else ''),a['queue'],a['dc'],b['pending'],
        max(r['b'].get('hot',0) for r in pairs) or '',max(r['heaps'][1]['backingStorageSize'] for r in rows if 'heaps' in r)/1e6,*mem,
        avg(host,'probe'),host['prepareRead']['total'],host['hash']['total'],avg(host,'manifest'),
        host['lastPage']-host['publish'],guest['lastPageRx']-guest['metaRx'],avg(host,'extract'),avg(host,'uploadRead'),
        avg(guest,'rank'),avg(guest,'select'),avg(host,'send'),sent,avg(guest,'receiveSync'),guest['peakPartial'],avg(host,'queue'),transit,
        *[avg(guest,k) for k in ['firstSegment','assembly','verify','request','insert','pageReply']]]
    out.writerow([round(v,4) if isinstance(v,float) else v for v in fields])
