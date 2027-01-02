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
summary_path = (out/"interruptions" if kind=="interrupt" else out)/profile/"summary.json"
previous_progress = None
last_progress = last
warned = False
trace = out/(mode+"-progress.jsonl")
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
        # A missing checkpoint is a diagnostic only. Never reset the workload,
        # credit a smoke result or retry an interrupted measurement.
        if samples % 2 == 0:
            try:
                state = json.loads(summary_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                state = {}
            progress = (state.get("completed"), state.get("workMs"))
            if progress != previous_progress:
                previous_progress, last_progress, warned = progress, now, False
            point = {k:state.get(k) for k in ("status","step","completed","workMs","errors","outside","incidents","crashCount")}
            point.update(utc=row["utc"], profile=profile, mode=mode, unchangedSeconds=int(now-last_progress))
            with trace.open("a",encoding="utf-8") as log:
                log.write(json.dumps(point)+"\n")
            if mode=="measure" and now-last_progress >= 180 and not warned and state.get("status") != "workload-complete":
                print("::warning::No new workload checkpoint in 3 minutes for "+profile+"; no automatic retry",flush=True)
                warned = True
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
assert report["errors"]==report["downloads"]==report["outside"]==0
assert report.get("incidents",0)==report.get("crashCount",0)==0
if kind=="qwen" and mode=="measure":
    assert len(report["idleChecks"])==2 and report["loads"]==report["unloads"]
    assert report["measuredCycles"]+2==report["completed"]
if mode=="measure":
    import statistics
    rows=[json.loads(line) for line in (out/"measure-resources.jsonl").read_text(encoding="utf-8").splitlines()]
    cpu=[r["survivingCpuPct"] for r in rows if r["survivingCpuPct"] is not None]
    rss=[r["rssMiB"] for r in rows if r["tracked"] and r["rssMiB"]>0]
    if rows:
        def minutes(group):
            usable = [x for x in group if x["tracked"] and x["rssMiB"]>0]
            vals = [x["survivingCpuPct"] for x in usable if x["survivingCpuPct"] is not None]
            return dict(n=len(usable), medianCpuPct=statistics.median(vals) if vals else None,
                        medianMiB=statistics.median(x["rssMiB"] for x in usable) if usable else None)
        print("RESOURCE_WINDOWS",json.dumps(dict(first20Samples=minutes(rows[:20]),last20Samples=minutes(rows[-20:]))),flush=True)
    print("RESOURCES_SUMMARY",json.dumps(dict(samples=len(rows),medianSurvivingCpuPct=statistics.median(cpu) if cpu else None,
        processTreeMedianMiB=statistics.median(rss) if rss else None,processTreeMaxMiB=max(rss,default=None))),flush=True)
    if profile in ("macos","apple"):
        web=[s for s in report["samples"] if s.get("pid") and s.get("rss")]
        if web:
            print("WEBCONTENT",json.dumps(dict(first=web[0],last=web[-1],pids=sorted(set(s["pid"] for s in web)),
                peakMiB=max(s["rss"] for s in web),samples=len(web))),flush=True)
        else:
            print("WEBCONTENT unavailable",flush=True)
    if kind=="qwen":
        measured=report["latencies"][:2*report["measuredCycles"]]
        for label in ("editor","ZIP"):
            times=sorted(x["ms"] for x in measured if x["label"]==label)
            print("INFERENCE",label,len(times),statistics.median(times),times[(95*len(times)-1)//100],flush=True)
if mode=="smoke":
    path.rename(out/"smoke.json")
print("CONFIRMED",profile,mode,report["workMs"],report.get("measuredCycles",report["completed"]),flush=True)
