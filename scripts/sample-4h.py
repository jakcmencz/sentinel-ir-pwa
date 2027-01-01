"""Sample the local test and its descendants. CPU is only for surviving PIDs."""
import datetime, json, os, pathlib, platform, subprocess, sys, time
import psutil

profile, kind, mode = sys.argv[1:]
assert mode in ("smoke", "measure")
assert (profile,kind) in {("windows","session"),("linux","session"),("apple","session"),("macos","session"),("desktop","interrupt"),("iphone","interrupt"),("android","interrupt"),("qwen3","qwen")}
if profile in ("apple","macos"):
    assert platform.machine() == {"apple":"arm64","macos":"x86_64"}[profile]
out = pathlib.Path("test-results")
out.mkdir(exist_ok=True)
arg = os.path.join(os.environ["RUNNER_TEMP"],"model.gguf") if kind=="qwen" else profile
flag = "smoke" if mode=="smoke" else ("four-hours" if kind=="interrupt" else "endurance")
print("RUN",profile,kind,mode,platform.system(),platform.machine(),os.environ["APP_REVISION"],flush=True)
child = subprocess.Popen(["node","scripts/"+kind+"-4h.mjs",arg,flag])
root = psutil.Process(child.pid)
prev = {}
last = time.monotonic()
samples = 0
with (out/(mode+"-resources.jsonl")).open("w",encoding="utf-8") as f:
    while child.poll() is None:
        now = time.monotonic()
        current = {}
        rss = node = peak = 0
        high = None
        try:
            procs = [root]+root.children(recursive=True)
        except psutil.Error:
            procs = []
        for p in procs:
            try:
                key = (p.pid,p.create_time())
                name = p.name()
                used = p.memory_info().rss
                t = p.cpu_times()
                current[key] = t.user+t.system
                rss += used
                if p.pid == root.pid:
                    node = used
                elif used>peak:
                    peak = used
                    high = [p.pid,name,round(peak/1048576,1)]
            except psutil.Error:
                continue
        shared = current.keys() & prev.keys()
        cpu = sum(max(0,current[k]-prev[k]) for k in shared)
        row = dict(utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   rssMiB=round(rss/1048576,1),nodeMiB=round(node/1048576,1),
                   largestChild=high,processes=len(current),tracked=len(shared),
                   survivingCpuPct=round(100*cpu/(now-last),1) if shared and now>last else None)
        line=json.dumps(row)
        f.write(line+"\n")
        f.flush()
        if samples%2==0:
            print("RESOURCE",line,flush=True)
        samples+=1
        prev,last = current,now
        try:
            child.wait(timeout=30)
        except subprocess.TimeoutExpired:
            pass
if child.returncode:
    sys.exit(child.returncode)
path=(out/"interruptions" if kind=="interrupt" else out)/profile/"summary.json"
report=json.loads(path.read_text(encoding="utf-8"))
assert report["app"]==os.environ["APP_REVISION"]
assert report["status"]=="passed" and report["completed"]>0
assert report["targetMs"]==(14400000 if mode=="measure" else 0)
assert report["workMs"]>=report["targetMs"]
if mode=="smoke":
    path.rename(out/"smoke.json")
print("CONFIRMED",profile,mode,report["workMs"],report["completed"],flush=True)
