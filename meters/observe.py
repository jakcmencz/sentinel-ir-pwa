"""Sample the local test process tree independently of the page. Linux only."""
import json, os, pathlib, subprocess, sys, time
out = pathlib.Path("test-results/measure")
out.mkdir(parents=True,exist_ok=True)
def process_sample(root):
    processes = {}
    for entry in pathlib.Path('/proc').glob('[0-9]*/stat'):
        try:
            fields = entry.read_text().rsplit(')',1)[1].split()
            processes[int(entry.parent.name)] = (int(fields[1]), int(fields[21]), int(fields[11])+int(fields[12]),fields[19])
        except (ValueError, IndexError, OSError):
            continue
    ids = {root}
    while True:
        grown = ids | {pid for pid,v in processes.items() if v[0] in ids}
        if grown==ids:
            break
        ids=grown
    rss = sum(processes[p][1] for p in ids if p in processes)*os.sysconf('SC_PAGE_SIZE')
    cpu = {(p,processes[p][3]):processes[p][2] for p in ids if p in processes}
    return rss, cpu
proc=subprocess.Popen(['node','meters/run.mjs',*sys.argv[1:],'measure'])
prev, peak, began = {}, 0, time.monotonic()
with (out/'processes.jsonl').open('w') as stream:
    while proc.poll() is None:
        rss, cpu=process_sample(proc.pid)
        peak=max(peak,rss)
        dticks=sum(max(0,v-prev[k]) for k,v in cpu.items() if k in prev)
        print(json.dumps(dict(s=round(time.monotonic()-began,2),rss=rss,processes=len(cpu),
            survivorCpuSeconds=dticks/os.sysconf('SC_CLK_TCK'))),file=stream,flush=True)
        prev=cpu
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            pass
print('PROCESS_TREE_PEAK_BYTES',peak,flush=True)
sys.exit(proc.returncode)
