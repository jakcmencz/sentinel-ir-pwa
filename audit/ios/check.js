(async()=>{
const questions=[
  ["capabilities","What can this program do?","Co tenhle program dokáže?"],
  ["capabilities","What does this script actually do?","Co vlastně dělá tenhle skript?"],
  ["capabilities","Can it access my files?","Může to číst moje soubory?"],
  ["capabilities","What can the app access on my phone?","K čemu může aplikace v mobilu přistupovat?"],
  ["capabilities","Will it connect to the internet?","Připojí se ten program k internetu?"],
  ["capabilities","Could the code change files?","Může kód měnit soubory?"],
  ["safety","Can I run it?","Můžu to spustit?"],
  ["safety","Is it safe to install this program?","Je bezpečné tenhle program nainstalovat?"],
  ["safety","What should I check before running it?","Co mám ověřit před spuštěním?"],
  ["safety","Is this GitHub project safe?","Je ten projekt z GitHubu bezpečný?"],
  ["safety","No signals. Can I run the code now?","Žádné signály. Můžu kód spustit?"],
  ["safety","Does low risk mean safe?","Znamená nízké riziko, že je to bezpečné?"],
  ["coverage","What could Sentinel not check?","Co Sentinel nedokázal zkontrolovat?"],
  ["coverage","What didn't you check in my ZIP?","Co jste v mém ZIPu nezkontrolovali?"],
  ["coverage","Why does it say 100% checked but only 14 fully parsed?","Proč je zkontrolováno 100 %, ale plně rozebráno jen 14?"],
  ["coverage","Are text-only checks enough?","Stačí jen textová kontrola?"],
  ["coverage","Is my ZIP safe with zero indicators?","Je ZIP s nulou nálezů bezpečný?"],
  ["coverage","What does incomplete mean in a ZIP?","Co znamená incomplete u ZIPu?"],
  ["coverage","Can I trust a ZIP with skipped files?","Můžu věřit ZIPu s přeskočenými soubory?"],
  ["coverage","Which files are still unchecked?","Které soubory ještě nejsou zkontrolované?"],
  ["optional","Do I need AI for a ZIP?","Potřebuji na ZIP umělou inteligenci?"],
  ["optional","Can I check my code without a model?","Můžu zkontrolovat kód bez modelu?"],
  ["optional","Can I refuse AI and keep using the editor?","Když odmítnu AI, půjde dál editor?"],
  ["optional","Do I have to download Qwen?","Musím stahovat Qwen?"],
  ["optional","Can I analyze a ZIP without AI offline?","Jde rozbor ZIPu offline bez AI?"],
  ["privacy","Does my code leave the phone?","Opustí můj kód telefon?"],
  ["privacy","Does Sentinel upload my ZIP?","Nahrává Sentinel můj ZIP na server?"],
  ["privacy","Who sees my IP address on GitHub Pages?","Kdo vidí moji IP adresu na GitHub Pages?"],
  ["privacy","Does my code go to GitHub?","Posílá se můj kód na GitHub?"],
  ["sharing","Can I share my ZIP report?","Můžu sdílet report ZIPu?"],
  ["sharing","Does an agent summary include file paths?","Obsahuje shrnutí pro agenta cesty k souborům?"],
  ["sharing","Why does Download agent JSON ask for permission?","Proč chce Download agent JSON souhlas?"],
  ["sharing","Can I download the ordinary report without AI?","Jde stáhnout běžný report bez AI?"],
  ["batch","Why did the ZIP stop at 100 files?","Proč se ZIP zastavil na 100 souborech?"],
  ["batch","How do I continue a batch?","Jak pokračovat v dávce?"],
  ["compare","Compare two ZIPs","Porovnat dva ZIPy"],
  ["checksum","Verify ZIP checksum","Ověřit kontrolní součet ZIPu"],
  ["flight","Can I use airplane mode?","Mohu zapnout režim letadla?"],
  ["model","Which model fits my device?","Který model zvolit?"],
  ["mcp","How do I set up MCP offline?","Jak připravit MCP offline?"],
  ["editor","How do I paste code on a phone?","Jak vložím kód na telefonu?"],
  ["unknown","Where is the nearest bakery?","Kde je nejbližší pekárna?"],
  ["compare","Compare two versions of a project","Chci porovnat dva ZIPy"],
  ["filter","Find an unchanged file","Nemůžu najít nezměněný soubor"],
  ["folder","Why is everything added after downloading ZIPs from GitHub?","Proč se po stažení ZIPů z GitHubu všechno změnilo?"],
  ["flight","Do I need internet for offline checks?","Jak si připravit režim letadla?"],
  ["install","How do I install Sentinel?","Jak nainstaluji Sentinel?"],
  ["handoff","Review my ZIP with AI","Jak předat ZIP pro AI?"],
  ["model","How much RAM do I need for Qwen?","Kolik paměti potřebuju pro Qwen?"],
  ["mcp","How do I set up an agent?","Jak nastavím agenta?"],
  ["signals","Incomplete","Jak číst signály?"],
  ["capabilities","What can it access?","K čemu může získat přístup?"],
  ["safety","Should I run this script?","Co mám zkontrolovat před spuštěním skriptu?"],
  ["unknown","What time is it in Prague?","Kolik je hodin v Praze?"],
  ["safety","Would you trust this repo enough to run it?","Mám tomu repu věřit a pustit ho?"],
  ["optional","Can I skip the AI download and still scan?","Musím kvůli analýze stahovat nějakou AI?"],
  ["privacy","Where do you send the files I open?","Kam putují moje soubory?"],
  ["capabilities","Which parts of my computer can this script touch?","Kam všude mi ten skript může sáhnout?"],
  ["coverage","Why were only some of the checked files parsed?","Jak to, že nejsou všechny soubory rozebrané?"],
  ["sharing","Will the exported report reveal the names of my files?","Uvidí někdo z reportu názvy souborů?"],
  ["batch","My ZIP got stuck after the first hundred","Po stovce to dál nejede, co teď?"],
  ["safety","Nothing was flagged. Am I good to go?","Nic to nenašlo, můžu to pustit?"],
  ["coverage","Does checked mean fully analyzed?","Je zkontrolováno totéž jako analyzováno?"],
  ["model","Which model should I use on an old phone?","Co za model utáhne starý telefon?"],
  ["install","How do I add this to my home screen?","Jak to přidám na plochu?"],
  ["unknown","Can you order me a pizza?","Objednáš mi pizzu?"],
  ["safety","The scan says low risk. Is it OK to run this?","Vidím nízké riziko. Můžu program spustit?"],
  ["capabilities","Does this tool know what the program can access?","Pozná to, k čemu bude mít program přístup?"],
  ["coverage","What is the difference between files checked and fully parsed?","Co je rozdíl mezi files checked a fully parsed?"],
  ["privacy","Does the ZIP get sent to the cloud?","Odešle se ZIP někam do cloudu?"],
  ["optional","Is a model required to scan the folder?","Je model nutný pro kontrolu složky?"],
  ["sharing","Are filenames included in the agent JSON?","Jsou v agent JSON i názvy souborů?"],
  ["batch","I still have a hundred files left. How can I continue?","Mám tu ještě stovku souborů. Jak mám pokračovat?"],
  ["safety","Is it safe even though there were no warnings?","Je to v pořádku, když tam nejsou varování?"],
  ["coverage","Why were some files not checked?","Proč některé soubory nezkontroloval?"],
  ["privacy","Can the author of Sentinel see my source code?","Vidí autor Sentinelu, co jsem tam vložil?"],
  ["model","Is Qwen too large for my phone memory?","Vejde se Qwen do paměti mobilu?"],
  ["unknown","Can you suggest a hiking trail?","Poradíš nějaký výlet?"],
  ["model","Can I run Qwen on my phone?","Můžu spustit Qwen na telefonu?"],
  ["mcp","Can I run MCP offline?","Mohu spustit MCP offline?"],
  ["compare","What is the difference between two ZIPs?","Jaký je rozdíl mezi dvěma ZIPy?"],
  ["unknown","Trust","Důvěra"],
  ["safety","It says green. Is it OK to go ahead?","Svítí to zeleně, je to v pohodě?"],
  ["safety","Can I run the tool my friend sent me?","Muzu spustit tu vec co mi poslal kamos?"],
  ["safety","Does low risk mean no risk?","Nízké riziko znamená nulové riziko?"],
  ["safety","What should I look for before installing an app?","Na co si dát bacha před instalací aplikace?"],
  ["capabilities","Could the script read photos on my phone?","Dostane se skript k fotkám v telefonu?"],
  ["capabilities","Can this app change my files without asking?","Umí ta aplikace měnit soubory bez ptaní?"],
  ["capabilities","Does this code talk to the internet?","Komunikuje ten kód se sítí?"],
  ["capabilities","What will this program do when I start it?","Co program udělá po zapnutí?"],
  ["coverage","Only 14 out of 25 fully parsed. What about the rest?","25 zkontrolovano ale 14 plne rozebrano co zbytek?"],
  ["coverage","Which parts were left out of the scan?","Co všechno zůstalo mimo kontrolu?"],
  ["coverage","Does checked include files read as text?","Počítá se textová kontrola mezi zkontrolované soubory?"],
  ["coverage","Can I trust this archive if one file was skipped?","Dá se archivu věřit, když přeskočil soubor?"],
  ["privacy","Does Sentinel upload my files anywhere?","Nahraje někam Sentinel moje soubory?"],
  ["privacy","Does my zip leave my laptop?","Opouští můj ZIP počítač?"],
  ["privacy","Who can see the code I paste here?","Kdo si může přečíst kód, co sem vložím?"],
  ["privacy","Do the developers see my code online?","Vidí vývojáři obsah mého projektu?"],
  ["optional","Can I skip the AI download?","Jde přeskočit stažení modelu?"],
  ["optional","Will this work without Qwen on Android?","Půjde to na mobilu bez Qwenu?"],
  ["optional","Do I have to install a model just for ZIPs?","Musím kvůli ZIPu instalovat model?"],
  ["optional","What works if I say no to AI?","Co mi zůstane, když nedám souhlas s AI?"],
  ["sharing","Which report hides my folder names?","Ktery report skryje jmena slozek?"],
  ["sharing","Is it OK to share my ZIP report with a colleague?","Je v pořádku sdílet report ZIPu s kolegou?"],
  ["sharing","Are file paths included in the agent JSON?","Jsou v agent JSON vidět cesty?"],
  ["sharing","Can the recipient see file names in the export?","Zjistí příjemce z exportu názvy souborů?"],
  ["flight","Will Sentinel work without an internet connection?","Funguje Sentinel bez internetu?"],
  ["flight","Do I have to connect to the internet to use Sentinel?","Musím se pro použití Sentinelu připojit k internetu?"],
  ["model","How much memory does a model need?","Kolik RAM potřebuje model?"],
  ["model","Which AI should I download for my phone?","Kterou AI si mám stáhnout do mobilu?"],
  ["editor","How do I paste this program from the clipboard?","Jak vložit program ze schránky?"],
  ["folder","Which folder should I use for comparing ZIPs?","Kterou složku použít k porovnání ZIPů?"],
  ["handoff","How do I review a ZIP report with a model?","Jak předat report ZIPu modelu?"],
  ["signals","What do the different risk levels mean?","Co znamenají stupně rizika?"],
  ["batch","Why did the scan stop at 100 files?","Proč se kontrola zastavila u 100 souborů?"],
  ["unknown","Can you show me a green bicycle?","Ukážeš mi zelené kolo?"],
  ["unknown","Is my photo in focus?","Je moje fotka ostrá?"],
  ["unknown","Should I skip dessert?","Mám si dnes odpustit dezert?"],
  ["privacy","Does Sentinel send my files?","Posílá Sentinel moje soubory?"],
  ["capabilities","Does this script send my files?","Posílá ten skript moje soubory?"],
  ["privacy","Does Sentinel IR upload my ZIP?","Nahraje Sentinel IR můj ZIP na server?"],
  ["capabilities","Does this program upload my ZIP?","Nahraje ten program můj ZIP na server?"],
  ["optional","Will checks work without consent to AI?","Půjde kontrola bez souhlasu s AI?"],
  ["mcp","What happens if I decline MCP?","Co když odmítnu MCP?"],
  ["safety","All I see is Low risk. Is it fine to go ahead?","Všude nízké riziko. Je to v pořádku?"],
  ["safety","Are zero findings a guarantee I can use this tool?","Když nejsou žádné nálezy, mám jistotu, že můžu ten nástroj používat?"],
  ["safety","What should I inspect before I run a downloaded script?","Co prověřit před spuštěním staženého skriptu?"],
  ["safety","Is this code safe enough to put on a work laptop?","Je tenhle kód bezpečný i pro služební notebook?"],
  ["capabilities","Could this program change the documents in my folder?","Může mi ten program měnit dokumenty ve složce?"],
  ["capabilities","Will this script send anything to a web server?","Pošle tenhle skript něco na webový server?"],
  ["capabilities","Can it look through my camera roll?","Může se mi to hrabat v galerii?"],
  ["capabilities","How can I tell if a script connects to a network?","Jak zjistím, jestli se skript připojuje k síti?"],
  ["coverage","Are the ones read as plain text counted in Files checked?","Zahrnuje počet zkontrolovaných souborů i ty přečtené jako text?"],
  ["coverage","Where can I see what the analysis left out?","Kde uvidím, co kontrola vynechala?"],
  ["coverage","The ZIP says incomplete. What might I be missing?","U ZIPu se píše neúplný rozbor. Co mi mohlo uniknout?"],
  ["coverage","Did you actually inspect every single file?","Opravdu jste prošli úplně každý soubor?"],
  ["privacy","Can anybody else read the source I pasted?","Uvidí někdo jiný zdroják, který jsem sem vložil?"],
  ["privacy","When I open a folder, does Sentinel send its contents anywhere?","Když otevřu složku, pošle Sentinel její obsah někam dál?"],
  ["privacy","Is the ZIP uploaded when I click Analyze?","Nahrává se můj ZIP na web, když kliknu na Analyze?"],
  ["privacy","Does all processing happen locally on my phone?","Probíhá veškeré zpracování přímo u mě v telefonu?"],
  ["optional","Can I still open files after I decline AI tools?","Když odmítnu funkce AI, otevřu pořád soubory?"],
  ["optional","Is a local model mandatory for project scans?","Je pro kontrolu projektu povinný lokální model?"],
  ["optional","Can I opt out of AI and keep working offline?","Můžu AI zamítnout a pracovat dál offline?"],
  ["optional","What happens if I don't download any models at all?","Co se stane, když si žádný model nestáhnu?"],
  ["sharing","If I share the report, what exactly will they get?","Když budu sdílet report, co přesně dostanou?"],
  ["sharing","Do paths show up in the export?","Jsou v exportu vidět cesty k souborům?"],
  ["sharing","Can I give a colleague the results without exposing file names?","Můžu předat kolegovi výsledky bez odhalení názvů souborů?"],
  ["sharing","Does the detailed JSON include the original source?","Je v podrobném reportu i původní zdrojový kód?"],
  ["analyze","How can I analyze code on my phone?","Jak analyzovat kód v mobilu?"],
  ["optional","Is AI mandatory for analysis on my phone?","Je pro analýzu v telefonu povinná AI?"]
];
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

const $=s=>document.querySelector(s), pause=ms=>new Promise(r=>setTimeout(r,ms));
let count=0; const errors=[];
const check=(x,msg)=>{if(!x)throw Error(msg)};
addEventListener('error',e=>errors.push(String(e.message)));
addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
try{
 const deadline=performance.now()+70000;
 while($('#offline-status')?.dataset.cache!=='ready'||$('#result-panel')?.dataset.state!=='done'){
   check(performance.now()<deadline,"boot failed");await pause(200)
 }
 check($('#app-build').textContent.trim()==='84f50c29','build mismatch');
 const source=$('#source').value;
 const p=$('#assistant-panel'),q=$('#assistant-question');
 const choose=text=>{const b=[...p.querySelectorAll("button")].find(b=>b.textContent===text);check(b,text);b.scrollIntoView({block:'center'});b.click()};
 if(!p.open)$('.assistant-help').click();
 const trafficStart=performance.now();
 for(const lang of [1,2]){
   if(lang===2)choose('Česky');
   else if(p.lang==='cs')choose('English');
   for(const row of questions){
     q.value=row[lang];q.dispatchEvent(new Event('input',{bubbles:true}));q.form.requestSubmit();
     await pause(40);
     const reply=$('.sa-answer').innerText;
     const title=headings[row[0]]?.[lang-1];
     if(title)check($('.sa-answer h2').innerText===title,'heading '+row[lang]);
     check(concepts[row[0]].every(re=>re.test(reply)),row[lang]+' -> '+reply);
     check(!q.value&&!$('#permission-dialog')&&p.open,'unexpected side effect');
     check(p.scrollWidth<=p.clientWidth+1&&$('.sa-body').scrollWidth<=$('.sa-body').clientWidth+1,'horizontal overflow '+row[lang]);
     count++;
   }
   choose(lang===1?'Before I run code…':'Než něco spustím…');
   check(p.querySelectorAll('.sa-choices button').length===7,"choices");
   choose(lang===1?'What did the scan miss?':'Co kontrola nepokryla?');
   choose(lang===1?'Check status…':'Zjistit stav…');
   choose(lang===1?'Decline':'Zamítnout');
   check(/Stav jsem nepřečetl|No status was read/.test($('.sa-answer').innerText),'refusal');
   choose(lang===1?'All topics':'Všechna témata');
 }
 check($('#source').value===source&&$('#local-ai-status').dataset.state==='locked'&&!$('.mcp-integration').getClientRects().length,'state changed');
 const resources=performance.getEntriesByType('resource').filter(r=>r.startTime>trafficStart&&/^https?:/.test(r.name));
 check(resources.every(r=>new URL(r.name).origin===location.origin),'external resource');
 check(!errors.length,errors.join(','));
 return {kind:'done',count,errors,ua:navigator.userAgent,dimensions:[innerWidth,innerHeight],online:navigator.onLine,observedRequests:resources.length};
}catch(e){return {kind:'fail',count,reason:String(e),errors,ua:navigator.userAgent}}
})().then(value=>fetch('/evidence',{method:'POST',body:JSON.stringify(value)}));