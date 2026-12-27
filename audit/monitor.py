import psutil,time,subprocess
with open('memory.tsv','w') as f:
 p=subprocess.Popen(['node','audit/bench.mjs','qwen3.gguf','qwen3','10800'])
 root=psutil.Process(p.pid)
 while p.poll() is None:
  rss=pss=count=0
  for c in root.children(recursive=True):
   try:
    if 'chrom' not in c.name():continue
    mem=c.memory_full_info()
    rss+=mem.rss
    pss+=mem.pss
    count+=1
   except (psutil.Error,OSError):pass
  print(int(time.time()*1000),count,round(pss/1048576,1),round(rss/1048576,1),file=f,flush=True)
  time.sleep(1)
 exit(p.returncode)
