import zipfile,io,struct,base64,hashlib,json,argparse
from pathlib import Path
a=argparse.ArgumentParser();a.add_argument('--out',required=True);p=Path(a.parse_args().out);p.mkdir(parents=True,exist_ok=True)
b=io.BytesIO()
with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:
 z.writestr('safe.js','export const count = 2;')
 z.writestr('test.py','print("hello")')
data=b.getvalue();(p/'valid.zip').write_bytes(data);e=data.rfind(b'PK\x05\x06');c=data.find(b'PK\x01\x02')
a=bytearray(data);struct.pack_into('<H',a,e+8,1);(p/'bad-count.zip').write_bytes(a)
a=bytearray(data);struct.pack_into('<H',a,c+34,1);(p/'bad-disk.zip').write_bytes(a)
a=bytearray(base64.b64decode('UEsDBBQAAAgAAAAAIQBk+f4QEgAAABIAAAAFAAAAb2suanNjb25zdCB2YWx1ZSA9IDQyOwpQSwECFAMUAAAIAAAAACEAZPn+EBIAAAASAAAABQAAAAAAAAAAAAAApIEAAAAAb2suanNQSwYGLAAAAAAAAAAtAC0AAAAAAAAAAAABAAAAAAAAAAEAAAAAAAAAMwAAAAAAAAA1AAAAAAAAAFBLBgcAAAAAaAAAAAAAAAABAAAAUEsFBgAAAAD///////////////8AAA=='));(p/'valid64.zip').write_bytes(a);struct.pack_into('<Q',a,a.find(b'PK\x06\x06')+24,0);(p/'bad64.zip').write_bytes(a)
with zipfile.ZipFile(p/'1000-mixed.zip','w',zipfile.ZIP_DEFLATED) as z:
 for i in range(1000):
  if i%10==0:n=f'code/{i}.js';v='function greet(name { return name; }'
  elif i%5==1:n=f'code/{i}.ts';v='export const a: number = 1;'
  elif i%5==2:n=f'code/{i}.py';v='def greet():\n    return "hi"\n'
  elif i%5==3:n=f'code/{i}.rs';v='fn main() { println!("hello"); }'
  elif i%5==4:n=f'code/{i}.tsx';v='export const A=()=> <div/>;'
  else:n=f'code/{i}.js';v='export const a=1;'
  z.writestr(n,v)
with zipfile.ZipFile(p/'large-limited.zip','w',zipfile.ZIP_DEFLATED) as z:
 for i in range(10): z.writestr(f'{i:02}.md', 'A'*(2*1024*1024))
 z.writestr('last.js','export const recovered=1;')
with zipfile.ZipFile(p/'heavy-files.zip','w',zipfile.ZIP_DEFLATED) as z:
 for i in range(20): z.writestr(f'heavy-{i}.js','const x'+str(i)+'=1;\n'+'// bounded test\n'*18000)
 z.writestr('last.py','print("recovery")')

with zipfile.ZipFile(p/'1000-mixed.zip') as z:
 files=[(f.filename,z.read(f)) for f in z.infolist()]
with zipfile.ZipFile(p/'1000-changed.zip','w',zipfile.ZIP_DEFLATED) as z:
 for name,data in reversed(files):
  z.writestr(name,b'export const a: number = 2;' if name=='code/1.ts' else data)
with zipfile.ZipFile(p/'999-checksums.zip','w',zipfile.ZIP_DEFLATED) as z:
 lines=[]
 for name,data in files[:-1]:
  z.writestr(name,data);lines.append(hashlib.sha256(data).hexdigest()+'  '+name)
 z.writestr('SHA256SUMS','\n'.join(lines)+'\n')
(p/'manifest.json').write_text(json.dumps({'cases':[{'id':f.stem,'file':f.name,'bytes':f.stat().st_size,'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in p.glob('*.zip')]},indent=2))
