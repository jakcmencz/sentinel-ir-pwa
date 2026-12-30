import re, subprocess, sys
import xml.etree.ElementTree as ET
root=ET.parse(sys.argv[1])
choices=[]
for node in root.iter('node'):
    attrs=node.attrib
    label=attrs.get('text','').strip()
    if attrs.get('package')=='android' and label in ('Wait','Close app'):
        if label=='Wait': choices.insert(0,(label,attrs['bounds']))
        continue
    if attrs.get('package')!='com.android.chrome': continue
    if '127.0.0.1:4179' in label and attrs.get('resource-id','').endswith('url_bar'):
        print('INFO address bar ready')
        sys.exit(0)
    if label.lower() in ('use without an account','no thanks','no, thanks','accept & continue','not now','skip','continue without an account','got it','decline','more','dismiss'):
        choices.append((label,attrs['bounds']))
if choices:
    label,bounds=choices[0]
    print('INFO Chrome setup',label)
    x,y,a,b=map(int,re.findall(r'\d+',bounds))
    subprocess.run(['adb','shell','input','tap',str((x+a)//2),str((y+b)//2)],check=True)
else:
    print('INFO waiting for Chrome',[(x.attrib.get('package'),x.attrib.get('text','')[:50]) for x in root.iter('node') if x.attrib.get('text')][:8])
sys.exit(1)
