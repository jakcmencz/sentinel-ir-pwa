import os,sys,hashlib,zipfile,json
out=sys.argv[1];os.makedirs(out,exist_ok=True);results=[]
def add(id,files):
    path=os.path.join(out,id+'.zip')
    with zipfile.ZipFile(path,'w',compression=zipfile.ZIP_DEFLATED) as z:
        for name,value in files: z.writestr(name,value)
    data=open(path,'rb').read()
    results.append(dict(id=id,file=id+'.zip',bytes=len(data),sha256=hashlib.sha256(data).hexdigest()))
code=b'const PRIVATE_SYNTHETIC_DEVICE_AUDIT=1;'
h=hashlib.sha256(code).hexdigest()
add('device-names',[('COM¹.js',code),('ordinary².js',code),('SHA256SUMS',h+'  COM¹.js\n'+h+'  ordinary².js\n')])
normal=b'const harmless=1;';sha=hashlib.sha256(normal).hexdigest()
add('valid-unicode',[('src/žluťoučký.js',normal),('SHA256SUMS',sha+'  src/žluťoučký.js\n')])
add('compare-before',[('changed.js','const x=1;'),('removed.js','const y=1;'),('same.js','const z=1;')])
add('compare-after',[('changed.js','const x=2;'),('added.js','const y=1;'),('same.js','const z=1;')])
open(os.path.join(out,'manifest.json'),'w').write(json.dumps({'cases':results},ensure_ascii=False))
