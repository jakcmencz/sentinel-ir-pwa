import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { makeZip } from "./archive-fixtures.mjs";

const questions = JSON.parse(await readFile(new URL("./guide-questions.json", import.meta.url), "utf8"));
// Test for required concepts in both languages, not a byte-for-byte copy of the answers.
const headings = {
  capabilities: ["What could the program do?", "Co může program dělat?"],
  safety: ["What should I check before running it?", "Co ověřit před spuštěním?"],
  coverage: ["What did the scan miss?", "Co kontrola nepokryla?"],
  optional: ["Do I need AI to start?", "Potřebuji k analýze AI?"],
  privacy: ["Does my code leave this device?", "Opustí můj kód zařízení?"],
  sharing: ["Which ZIP report can I share?", "Který report ZIPu můžu sdílet?"]
};
const concepts = {
  capabilities: [/File calls/, /Network calls/, /permissions|oprávnění/, /cannot rule out|nelze vyloučit/],
  safety: [/zero signals|nula signálů/, /cannot prove|nezaručují/, /install scripts|instalační skripty/],
  coverage: [/fully parsed/i, /text-only|textovou kontrolu/, /Continue remaining/, /What Sentinel did not verify/],
  optional: [/decline AI|AI můžeš odmítnout/, /without a model|bez modelu/, /Offline ready/],
  privacy: [/GitHub/, /IP/, /without uploading|bez nahrávání/, /if you run it|po spuštění/],
  sharing: [/Download detailed JSON/, /Download agent JSON/, /paths|cesty/, /omits raw source code|zdrojový kód vynechává/, /permission|povolení/],
  batch: [/Continue remaining/, /Analyze again/],
  compare: [/Compare locally/, /Added/, /Removed/],
  checksum: [/SHA-256/, /safe|bezpečnost/],
  flight: [/Offline check/, /Check again/, /Offline ready/],
  model: [/Qwen/, /DeepSeek/, /MB/],
  mcp: [/Enable MCP setup/, /analyze_file/],
  editor: [/paste|vložen/i, /clipboard|schránk/i],
  analyze: [/Analyze locally/, /Full screen/, /2 MiB/],
  unknown: [/couldn't match|nerozumím/],
  folder: [/Compare inside folders/],
  filter: [/All path groups/],
  install: [/Install options/],
  handoff: [/Copy path-free agent summary/],
  signals: [/Signals/, /Incomplete/]
};

export async function checkQuestions(page) {
  const panel = page.locator("#assistant-panel");
  await page.click(".assistant-help");
  for (const [column, lang] of [[1,"en"], [2,"cs"]]) {
    if (lang === "cs") await panel.getByText("Česky",{exact:true}).click();
    assert.equal(await panel.getAttribute("lang"),lang);
    const menu=lang==="cs"?"Než něco spustím…":"Before I run code…";
    const home=lang==="cs"?"Všechna témata":"All topics";
    await panel.getByText(menu,{exact:true}).click();
    await panel.getByText(lang==="cs"?"Co kontrola nepokryla?":"What did the scan miss?",{exact:true}).click();
    assert.match(await panel.innerText(),/Continue remaining/);
    await panel.getByText(home,{exact:true}).click();
    for (const row of questions) {
      const question = row[column];
      await page.fill("#assistant-question", question);
      await page.press("#assistant-question", "Enter");
      const reply = await panel.locator(".sa-answer").innerText();
      const heading = headings[row[0]]?.[column-1];
      if (heading) assert.equal(await panel.locator(".sa-answer h2").innerText(), heading, question);
      for (const required of concepts[row[0]]) {
        assert.match(reply, required, question+" → "+reply);
      }
      assert.ok(await panel.getByText(menu,{exact:true}).isVisible());
      assert.equal(await page.inputValue("#assistant-question"),"");
      assert.equal(await page.locator("#permission-dialog").count(),0);
    }
    await page.fill("#assistant-question","zip");
    await page.press("#assistant-question","Enter");
    await panel.getByText(menu,{exact:true}).click();
    assert.equal(await panel.locator(".sa-choices button").count(),7);
    await panel.getByText(home,{exact:true}).click();
  }
  await panel.locator(".sa-close").click();
  assert.equal(await page.getAttribute("#local-ai-status","data-state"),"locked");
  assert.ok(await page.isHidden(".mcp-integration"));
  return questions.length * 2;
}

export async function checkCoverage(page) {
  const panel = page.locator("#assistant-panel");
  const choose = name => panel.getByText(name,{exact:true}).click();
  const ask = async () => {
    await page.fill("#assistant-question","Co jste v mém ZIPu nezkontrolovali?");
    await page.press("#assistant-question","Enter");
    await choose("Zjistit stav…");
    assert.doesNotMatch(await panel.innerText(),/100\/102|101\/102/);
  };
  const secret = "PRIVATE_EXAMPLE_421";
  const files=Array.from({length:98},(_,i)=>({name:i+".js",content:"const n="+i+";"}));
  files.push({name:"notes.md",content:secret},{name:"invalid.js",content:"function unfinished("},
             {name:secret+".js",content:"const last=1;"},{name:"image.png",content:"placeholder"});
  await page.setInputFiles("#archive-input",{name:secret+".zip",mimeType:"application/zip",buffer:makeZip(files)});
  await page.waitForSelector('#archive-panel[data-scan="partial"]',{timeout:60000});
  await page.click(".assistant-help");
  if(await panel.getAttribute("lang")==="en") await choose("Česky");
  await ask();
  await choose("Zamítnout");
  assert.match(await panel.innerText(),/Stav jsem nepřečetl/);
  await ask();
  await choose("Povolit jednou");
  const first=await panel.innerText();
  assert.match(first,/100\/102/);
  assert.match(first,/zbývá 1/);
  assert.doesNotMatch(first,/PRIVATE_EXAMPLE/);
  assert.equal(await page.getAttribute("#archive-panel","data-scan"),"partial");
  await choose("Ukaž mi jak");
  assert.equal(await page.evaluate(()=>document.activeElement.id),"archive-resume");
  await page.click("#archive-resume");
  await page.waitForSelector('#archive-panel[data-scan="finished"]');
  await page.click(".assistant-help");
  await ask();
  await choose("Povolit jednou");
  const second=await panel.innerText();
  for(const item of ["101/102","plně rozebráno 99","Neúplný rozbor 1","jen text 1",
    "nevhodné ke kontrole 1","zbývá 0","nemají úplný rozbor"]) assert.ok(second.includes(item),second);
  assert.doesNotMatch(second,/PRIVATE_EXAMPLE/);
  await choose("Ukaž mi jak");
  assert.equal(await page.evaluate(()=>document.activeElement.closest("details")?.id),"archive-limitations");
}

// Same "checked" fraction, deliberately different meanings. Never infer a safety
// verdict from a percentage or carry the previous archive's state into the next.
export async function checkArchiveTransitions(page) {
  const panel=page.locator("#assistant-panel");
  const code={name:"sample.js",content:"export const a=1;"};
  const notes={name:"notes.md",content:"Just a note."};
  const invalid={name:"bad.js",content:"function unfinished("};
  const image={name:"image.png",content:"placeholder"};
  const examples=[
    ["empty", [], "idle", ["Checked 0/0","No eligible files"]],
    ["excluded", [image], "idle", ["Checked 0/1","ineligible 1","No eligible files"]],
    ["inventory", [code], "idle", ["Checked 0/1","remaining 1","Inventory only"]],
    ["parsed", [code], "finished", ["Checked 1/1","fully parsed 1","does not prove"]],
    ["notes", [notes], "finished", ["Checked 1/1","fully parsed 0","text only 1","not fully parsed"]],
    ["syntax", [invalid], "finished", ["Checked 1/1","fully parsed 0","Incomplete 1","text only 0","not fully parsed"]],
    ["mixed", [code,notes,invalid,image], "finished", ["Checked 3/4","fully parsed 1","Incomplete 1","text only 1","ineligible 1","remaining 0"]],
    ["damaged", null, "error", ["could not be opened"]],
    ["recovered", [code], "finished", ["Checked 1/1","fully parsed 1","Incomplete 0","text only 0","does not prove"]]
  ];
  page.on("dialog", dialog=>dialog.accept());
  for(const [id,files,state,expected] of examples) {
    await page.setChecked("#archive-auto",id!=="inventory");
    await page.setInputFiles("#archive-input",{name:"PRIVATE_"+id+".zip",mimeType:"application/zip",
      buffer:files ? makeZip(files) : Buffer.from("Not an archive")});
    await page.waitForSelector(state==="error" ? '#archive-panel[data-state="error"]'
      : '#archive-panel[data-state="done"][data-scan="'+state+'"]');
    await page.click(".assistant-help");
    if(await panel.getAttribute("lang")==="cs") await panel.getByText("English",{exact:true}).click();
    await page.fill("#assistant-question","What did the scan miss?");
    await page.press("#assistant-question","Enter");
    await panel.getByText("Check status…",{exact:true}).click();
    assert.doesNotMatch(await panel.innerText(),/Checked \d/);
    await panel.getByText("Allow once",{exact:true}).click();
    const text=await panel.innerText();
    for(const word of expected) assert.ok(text.includes(word),id+" → "+text);
    assert.doesNotMatch(text,/PRIVATE_|sample\.js|notes\.md|bad\.js|image\.png/);
    if(id==="damaged") assert.doesNotMatch(text,/Checked \d/);
    await panel.locator(".sa-close").click();
  }
  return examples.length;
}
