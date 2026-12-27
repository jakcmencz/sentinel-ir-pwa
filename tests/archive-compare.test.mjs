import assert from "node:assert/strict";
import test from "node:test";
import { crc32 } from "node:zlib";
import { compareArchives } from "../src/archiveCompare.js";
import { encryptedArchive, makeZip, makeTgz } from "./archive-fixtures.mjs";

const zip = files => makeZip(files);
const wrap = bytes => new Blob([bytes]);
async function run(before, after, limits) {
  const messages = [];
  await compareArchives(wrap(before), wrap(after), value => messages.push(value), limits);
  return messages;
}
function completed(messages) {
  const result = messages.at(-1);
  assert.equal(result.type, "comparison-done", JSON.stringify(messages.slice(-1)));
  return result;
}
function rows(result) {
  return Object.fromEntries(result.rows.map(row => [row.before[0]?.name || row.after[0].name, row.status]));
}

test("compare exact bytes independent of CRC collisions, timestamps, order and compression", async () => {
  assert.equal(crc32(Buffer.from("plumless")), crc32(Buffer.from("buckeroo")));
  const before = zip([
    {name:"folder/"}, {name:"collision.js",content:"plumless"},
    {name:"same.js",content:"const a=1;"}, {name:"same.bin",content:Buffer.from([0xff,0x00,0x80])},
    {name:"empty",content:""}, {name:"removed.py",content:"print(1)"}, {name:"changed.bin",content:"12"}
  ]);
  const after = zip([
    {name:"changed.bin",content:"123"}, {name:"empty",content:""}, {name:"same.bin",content:Buffer.from([0xff,0x00,0x80]),deflate:true},
    {name:"same.js",content:"const a=1;",deflate:true}, {name:"collision.js",content:"buckeroo"}, {name:"new.py",content:"print(2)"}
  ]);
  const result = completed(await run(before, after));
  assert.equal(result.beforeFolders, 1);
  assert.equal(result.afterFolders, 0);
  assert.deepEqual(rows(result), {"changed.bin":"Changed", "collision.js":"Changed", "empty":"Same bytes", "new.py":"Added", "removed.py":"Removed", "same.bin":"Same bytes", "same.js":"Same bytes"});
});

test("aliases, unsafe paths and links never produce confident results", async () => {
  const before = zip([
    {name:"same/x.js",content:"a"},{name:"same\\x.js",content:"b"},
    {name:"Case.ts",content:"x"},{name:"café.ts",content:"x"},
    {name:"CON.js",content:"x"},{name:"link.js",mode:0o120777,content:"outside"},
    {name:"parent",content:"x"},{name:"parent/file.js",content:"x"},
    {name:"normal.js",content:"x"},{name:"invisible\u200b.js",content:"x"}
  ]);
  const after = zip([
    {name:"same/x.js",content:"a"},{name:"case.ts",content:"x"},
    {name:"cafe\u0301.ts",content:"x"},{name:"normal.js",content:"x"}
  ]);
  const result = completed(await run(before, after));
  assert.equal(result.rows.find(row=>row.before[0]?.name==="same/x.js").before.length,2);
  assert.equal(result.rows.filter(row=>row.status==="Same bytes").length,1);
  assert.ok(result.rows.every(row=>row.status==="Unknown" || row.before[0].name==="normal.js"));
});

test("unreadable entries, unsupported codecs, encryption and cap overruns stay unknown", async () => {
  const good = zip([{name:"corrupt.js",content:"original"}]);
  const damaged = Buffer.from(good); damaged[30 + Buffer.byteLength("corrupt.js")] ^= 0x80;
  assert.equal(rows(completed(await run(good, damaged)))["corrupt.js"],"Unknown");
  assert.equal(rows(completed(await run(zip([]), damaged)))["corrupt.js"],"Unknown");
  const unsupported = zip([{name:"codec.bin",content:"abc"}]);
  unsupported.writeUInt16LE(12,8);
  unsupported.writeUInt16LE(12,unsupported.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]))+10);
  assert.equal(rows(completed(await run(zip([]), unsupported)))["codec.bin"],"Unknown");
  assert.ok(completed(await run(zip([]), encryptedArchive())).rows.every(row=>row.status==="Unknown"));
  const budgetFiles = zip([{name:"a",content:"12345678"},{name:"b",content:"12345678"},{name:"c",content:"123456789"}]);
  assert.deepEqual(rows(completed(await run(budgetFiles,budgetFiles,{maxEntryBytes:8,maxTotalBytes:8,maxElapsedMs:60_000}))),{a:"Same bytes",b:"Unknown",c:"Unknown"});
});

test("whole archive directory failure cannot masquerade as all paths added or removed", async () => {
  const valid = zip([{name:"a.js",content:"x"}]);
  for(const invalid of [Buffer.from("not a ZIP"),zip([{name:"../escape.js",content:"x"}]),zip([{name:"dir//duplicate.js",content:"x"}]),zip(Array.from({length:1001},(_,i)=>({name:`${i}`})))]) {
    for(const [a,b] of [[valid,invalid],[invalid,valid]]) {
      const messages = await run(a,b);
      assert.equal(messages.length,1);
      assert.equal(messages[0].type,"comparison-error");
      assert.ok(!Object.hasOwn(messages[0],"rows"));
    }
  }
});

test("nested ZIP and TGZ compared as opaque regular bytes without recursive names or parsing", async () => {
  const inner1 = makeTgz([{name:"package/a.js",content:"const n=1"}]);
  const inner2 = makeTgz([{name:"package/a.js",content:"const n=2"}]);
  const z = zip([{name:"inner.js",content:"x"}]);
  const result = completed(await run(zip([{name:"pkg.tgz",content:inner1},{name:"nested.zip",content:z}]),zip([{name:"pkg.tgz",content:inner2},{name:"nested.zip",content:z}])));
  assert.deepEqual(rows(result),{"nested.zip":"Same bytes","pkg.tgz":"Changed"});
  assert.ok(!JSON.stringify(result).includes("package/a.js"));
});

test("progress and pagination input stay bounded for 1,000-entry ZIPs", async () => {
  const before = zip(Array.from({length:1000},(_,i)=>({name:`before-${i}.txt`,content:"x"})));
  const after = zip(Array.from({length:1000},(_,i)=>({name:`after-${i}.txt`,content:"x"})));
  const messages=await run(before,after);
  const result=completed(messages);
  assert.equal(result.rows.length,2000);
  assert.equal(result.rows.filter(row=>row.status==="Added").length,1000);
  assert.equal(result.rows.filter(row=>row.status==="Removed").length,1000);
  assert.equal(messages.filter(message=>message.type==="comparison-progress").length,100);
});

test("comparing inside two single folders is opt-in and retains the original names", async () => {
  const pair = async (before, after, relative) => {
    const messages = [];
    await compareArchives(wrap(zip(before)), wrap(zip(after)), m => messages.push(m), undefined, relative);
    return completed(messages);
  };
  const old = [{name:"project-main/a.js", content:"a\nb\nc\n"}];
  const next = [{name:"project-v2/a.js", content:"a\nnew\nb\nc\n"}];
  const full = await pair(old, next, false);
  assert.deepEqual(full.roots, ["project-main/", "project-v2/"]);
  assert.deepEqual(full.rows.map(row => row.status).sort(), ["Added", "Removed"]);
  const inside = await pair(old, next, true);
  assert.equal(inside.rows[0].before[0].name, old[0].name);
  assert.deepEqual(inside.rows[0].diff, [{sign:"+", number:2, text:"new"}]);
  assert.equal((await pair(old, [...next,{name:"other.js",content:"x"}], true)).relative, false);
  assert.equal((await pair(old, [{name:"project-v2/A.js",content:"x"}], true)).rows[0].status, "Unknown");
});

test("byte changes survive binary, invalid UTF-8 and preview limits", async () => {
  for (const content of [Buffer.from([0,1]), Buffer.from([255]), "z".repeat(65537), "line\n".repeat(101)]) {
    const result = completed(await run(zip([{name:"a",content:"a"}]),zip([{name:"a",content}])));
    assert.equal(result.rows[0].status, "Changed");
    assert.equal(result.rows[0].diff, undefined);
  }
  const result = completed(await run(zip([{name:"a",content:"a\r\n"}]),zip([{name:"a",content:"a"}])));
  assert.deepEqual(result.rows[0].diff.map(x=>x.text), ["a [CRLF]", "a [no final newline]"]);
});
