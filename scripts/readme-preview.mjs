import {readFile} from 'node:fs/promises';
import {chromium,webkit,firefox} from 'playwright';
import assert from 'node:assert/strict';
const src = await readFile('docs/offline-stress.svg','utf8');
const img = src.match(/data:image\/jpeg;base64,[a-zA-Z0-9+\/=]+/)[0];
const doc=await readFile('README.md','utf8');
const picture=doc.match(/<picture>[\s\S]*?<\/picture>/)[0];
const still=await readFile('docs/offline-stress.jpg');
assert.equal(still.toString('base64'),img.split(',')[1]);
const engine = process.argv[2];
const browser = await ({chromium,webkit,firefox}[engine]).launch();
try {
const page=await browser.newPage({viewport:{width:1280,height:840},reducedMotion:'no-preference'});
let outside=[];
await page.route('**/*',route=>{
 let url=route.request().url();
 if(url==='https://test.invalid/') return route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{background:#0d1117;margin:0}img{position:absolute;top:0;width:840px}#narrow{left:850px;width:360px}#ref{left:850px;top:370px;width:360px}</style>'+picture.replace('<img ','<img id="wide" ')+picture.replace('<img ','<img id="narrow" ')+'<img id="ref" src="'+img+'">'});
 if(url==='https://test.invalid/docs/offline-stress.jpg')return route.fulfill({contentType:'image/jpeg',body:still});
 if(url==='https://test.invalid/docs/offline-stress.svg')return route.fulfill({contentType:'image/svg+xml',body:src});
 outside.push(url);return route.abort();
});
const evaluator=await browser.newPage();
async function frame(name){
 const shot=await page.screenshot({animations:'allow'});
 const stats=await evaluator.evaluate(async ({name,data})=>{
 const image=new Image; image.src='data:image/png;base64,'+data;await image.decode();
 const cv=document.createElement('canvas');cv.width=1280;cv.height=840;const ctx=cv.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);
 const mob=ctx.getImageData(850,0,360,360).data,ref=ctx.getImageData(850,370,360,360).data;
 let error=0,light=0;
 for(let i=0;i<ref.length;i+=4){for(let j=i;j<i+3;j++)error+=Math.abs(mob[j]-ref[j]);if(mob[i+1]>155)light++}
 const c=window.sheet??=document.createElement('canvas');
 if(name==='early'){c.width=1080;c.height=720}
 const n=['early','count','first','middle','warning','done'].indexOf(name);
 if(n!==-1)c.getContext('2d').drawImage(cv,0,0,840,840,n%3*360,Math.floor(n/3)*360,360,360);
 if(name==='done')window.done=ctx.getImageData(0,0,840,840).data;
 let different=0;
 if(name==='held'||name==='reduced'){const a=ctx.getImageData(0,0,840,840).data; for(let i=0;i<a.length;i++) if(window.done[i]!==a[i])different++}
 return {name,error:Math.round(error/360/360/3*100)/100,light,different};
 },{data:shot.toString('base64'),name});
 console.log('FRAME',JSON.stringify(stats));return stats;
}
await page.goto('https://test.invalid/');
assert.ok((await page.locator('#wide').evaluate(el=>el.currentSrc)).endsWith('.svg'));
const start=Date.now(),stats={};
for(const [name,ms] of Object.entries({early:600,count:2470,first:4510,middle:6500,warning:8280,done:9930,held:11700})){
 await page.waitForTimeout(Math.max(1,start+ms-Date.now()));
 stats[name]=await frame(name);
}
await page.emulateMedia({reducedMotion:'reduce'});await page.reload();await page.waitForTimeout(330);stats.reduced=await frame('reduced');
console.log("Reduced asset", await page.locator('#wide').evaluate(el=>el.currentSrc));
assert.ok((await page.locator('#wide').evaluate(el=>el.currentSrc)).endsWith('.jpg'));
const uri=await evaluator.evaluate(()=>window.sheet.toDataURL('image/jpeg',.80));
if(engine==='chromium'||stats.done.error>4){for(const line of uri.split(',')[1].match(/.{1,4096}/g))console.log('CONTACT '+line)}
console.log('NETWORK',JSON.stringify(outside));
assert.ok(stats.done.light>8000);
assert.ok(stats.done.error<4&&stats.reduced.error<4);
assert.ok(stats.early.error>12&&stats.count.error>10&&stats.middle.error>4);
assert.ok(stats.done.light>stats.middle.light);
assert.equal(stats.held.different,0);
assert.deepEqual(outside,[]);
}finally {await browser.close()}