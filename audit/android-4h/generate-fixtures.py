import zipfile,hashlib,json,argparse
from pathlib import Path
a=argparse.ArgumentParser()
a.add_argument('--out',required=True)
p=Path(a.parse_args().out);p.mkdir(parents=True,exist_ok=True)
for count in (2,101,1000):
 with zipfile.ZipFile(p/f'benign-{count}.zip','w',zipfile.ZIP_DEFLATED) as z:
  for i in range(count):
   z.writestr(f'code/{i}.js',f'export const item{i}={i};\n')
with zipfile.ZipFile(p/'benign-1000.zip') as z:
 files=[(f.filename,z.read(f)) for f in z.infolist()]
with zipfile.ZipFile(p/'benign-changed.zip','w',zipfile.ZIP_DEFLATED) as z:
 for name,data in reversed(files):
  z.writestr(name,b'export const item1=1001;\n' if name=='code/1.js' else data)
(p/'manifest.json').write_text(json.dumps({'cases':[{'id':f.stem,'file':f.name,'bytes':f.stat().st_size,'sha256':hashlib.sha256(f.read_bytes()).hexdigest()} for f in p.glob('*.zip')]},indent=2))
