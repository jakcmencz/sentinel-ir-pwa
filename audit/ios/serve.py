import json, time, threading, os, sys
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
last=time.monotonic()
begin=None
result=None
count=0
class Handler(SimpleHTTPRequestHandler):
 def do_POST(self):
  global last,begin,result,count
  if self.path!='/evidence': return self.send_error(404)
  info=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  now=time.monotonic()
  kind=info['kind']
  if kind=='ready': begin=now
  if kind=='pass': count+=1
  if kind=='fail' or info['errors']: result=1
  if kind=='done' and result is None: result=0 if begin and now-begin>=14399 and info['elapsed']>=14400000 and count>=3 else 1
  last=now
  with open('ios.ndjson','a') as f: print(json.dumps(info),file=f)
  if kind!='pass' or count%20==1: print(info,flush=True)
  self.send_response(204);self.end_headers()
 def log_message(self,*a):pass
os.chdir('audit-serve')
httpd=ThreadingHTTPServer(('127.0.0.1',8123),Handler)
threading.Thread(target=httpd.serve_forever,daemon=True).start()
while result is None and time.monotonic()-last<210:time.sleep(2)
print('IOS_END',result,count,flush=True)
sys.exit(1 if result is None else result)
