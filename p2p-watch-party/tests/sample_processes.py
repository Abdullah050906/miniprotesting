"""Sample the two Chrome trees for a fresh --performance RUN_LOG. Requires psutil."""
import json, pathlib, sys, time, psutil
path = pathlib.Path(sys.argv[1])
for _ in range(300):
    if path.exists() and path.stat().st_size:
        break
    time.sleep(.2)
with path.open() as f:
    head = json.loads(f.readline())
peers = [psutil.Process(int(head[k])) for k in ('hpid', 'gpid')]
with path.with_suffix('.rss').open('x') as out:
    while all(p.is_running() for p in peers):
        rows = []
        for root in peers:
            rss = cpu = 0
            for p in [root] + root.children(recursive=True):
                try:
                    c = p.cpu_times()
                    cpu += c.user + c.system
                    rss += p.memory_info().rss
                except psutil.NoSuchProcess:
                    continue
            rows.append((rss,cpu))
        print(round(time.time()*1000-head['start']), *rows[0], *rows[1], file=out, flush=True)
        time.sleep(2)
