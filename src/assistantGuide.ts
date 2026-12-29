import { LOCAL_MODEL_PROFILES } from "./localModelProfiles";

export type Language = "en" | "cs";
export type Category = "code" | "zip" | "compare" | "offline" | "models" | "mcp";
export type Topic = {
  group: Category;
  title: [string, string];
  body: [string, string];
  match: RegExp | readonly (RegExp | ((words: string) => boolean))[];
  main?: string;
  runner?: string;
  check?: "zip" | "core" | "engine" | "pause";
};

export const groups: Record<Category, [string,string]> = {
  code: ["Code & results","Kód a výsledky"], zip: ["ZIP analysis","Rozbor ZIPu"],
  compare: ["Compare ZIPs","Porovnat ZIPy"], offline: ["Offline & install","Offline a instalace"],
  models: ["Local models","Lokální modely"], mcp: ["MCP & agents","MCP a agenti"]
};

function modelList(lang: Language) {
  const size = new Intl.NumberFormat(lang === "cs" ? "cs-CZ" : "en-US", {maximumFractionDigits:2});
  return [...LOCAL_MODEL_PROFILES].sort((a,b)=>a.size-b.size).map(p=>{
    const file = p.size < 1e9 ? Math.round(p.size/1e6)+" MB" : size.format(p.size/1e9)+" GB";
    const note = p.id === "qwen3" ? ["try first on mobile","první volba pro mobil"] :
      p.id === "qwen-coder" ? ["code focused","zaměřený na kód"] : ["desktop first","spíše pro PC"];
    return p.title+" · "+file+"\n"+note[lang==="cs"?1:0];
  }).join("\n\n");
}

// Pair a subject with a second clue in either order. For example, "read" alone
// cannot tell us whether a script reads photos or someone sees pasted code.
function together(...clues: RegExp[]) {
  return (words: string) => clues.every(clue => clue.test(words));
}
const program = /\b(?:program|app\b|application|code\b|script|tool\b|skript|kod\b|aplikac)/;
const archive = /\b(?:zip|archiv)/;
const model = /\b(?:ai\b|model|qwen|deepseek|umel\w* inteligenc)/;
const report = /\b(?:report|export|summary|zprav|shrnuti|souhrn)/;

// Distinguish the behaviour of inspected code from Sentinel's own handling
// of the input. The privacy answer must never vouch for a third-party script.
function programTransfer(words: string) {
  if (/\bsentinel\w*\b/.test(words)) return false;
  return /\b(?:script|program|skript|this code|that code|the code|ten kod|tento kod|tenhle kod)\b.*\b(?:send|upload|transmit|odes|posil|posle|nahra[jv])/.test(words)
    || /\b(?:odesila|odesle|posila|posle|nahraje)\b.*\b(?:skript|program|ten kod|tento kod|tenhle kod)\b/.test(words);
}

const inputTransfer = together(
  /\b(?:code|files?|source|zip|sentinel|kod|soubor|projekt|archiv)/,
  /\b(?:upload|send|sent to|go to github|odesil|odesl|posila|posle|nahra[jv]|opusti|opousti|putuj)/
);

// Also exposed as a menu so an unfamiliar phrasing never blocks these answers.
export const decisionTopics: Topic[] = [
  // Match the decision being asked about before broad words such as "GitHub",
  // "install", "agent" or "ZIP". These answers never inspect the current project.
  {group:"zip",title:["Which ZIP report can I share?","Který report ZIPu můžu sdílet?"],
    match:[
      /\b(?:agent json|path free|detailed (?:json|report)|bez cest)\b/,
      together(report, /\b(?:source code|raw source|zdrojov\w* kod|puvodni kod)/),
      together(/\b(?:results?|vysledk)/, /\b(?:colleague|share|recipient|koleg|sdil|prijemc)/,
        /\b(?:names?|files?|paths?|nazv|jmen|cest)/),
      together(report, /\b(?:shar|sdil|download|stahnout|without ai|bez ai|recipient|prijemc)/),
      together(/\b(?:agent|report|export|summary|zprav|shrnuti|souhrn)/,
        /\b(?:paths?\b|file ?names?|names?\b|cest[ayue]|nazv|jmen|slozek)/)
    ],
    main:"archive-review",body:[
      "Download detailed JSON works without AI and can include file paths and checksums. It omits raw source code. Download agent JSON omits paths and source code. It requires AI permission because it prepares a handoff. After enabling, select it again. Neither button sends the report to an agent. Check the contents and your permission to share first.",
      "Download detailed JSON funguje bez AI a může obsahovat cesty k souborům a kontrolní součty. Samotný zdrojový kód vynechává. Download agent JSON vynechává cesty i zdrojový kód. Připravuje podklady pro agenta, proto vyžaduje povolení AI. Po povolení klikni znovu. Ani jedno tlačítko report agentovi neodesílá. Před sdílením ověř obsah i oprávnění."]},
  {group:"offline",title:["Does my code leave this device?","Opustí můj kód zařízení?"],
    match:[
      together(/\b(?:processing|processed|analysis|zpracov|analyza\b)/,
        /\b(?:local|on my (?:phone|device|computer)|lokal|u me|v telefonu|v mobilu|v zarizeni)/,
        /\b(?:happen|take place|processed|entirely|all processing|probiha|primo|veskere|zpracovava)/),
      /\bip (?:address|adres)|\bgithub pages\b.*(?:privacy|soukrom)/,
      together(/\b(?:who|anyone|anybody|someone|somebody|author|developer|kdo|nekdo|autor|vyvojar)/,
        /\b(?:see|view|read|receive|vidi|uvidi|prect|precist|cist|dostane)/,
        /\b(?:code|files?|source|zip|paste|sentinel|kod|soubor|vloz|projekt)/),
      words => !programTransfer(words) && (inputTransfer(words)
        || /\b(?:my code|my zip|my files|source).*(?:leave|stay on)/.test(words)
        || /\b(?:kod|zip|soubory).*(?:na server|do cloudu|na github|zustan.*(?:mobil|telefon|zarizeni))/.test(words))
    ],
    main:"hosting-privacy",body:[
      "Sentinel checks files in your browser without uploading them. This says nothing about what the program might send if you run it. GitHub logs your IP address for security when you load the hosted app online. Sharing a report is a separate choice. Other apps can read a shared clipboard, and an external agent may send data elsewhere.",
      "Sentinel kontroluje soubory v prohlížeči bez nahrávání na server. Z toho nelze poznat, co může program po spuštění odeslat. Když stránku načteš online z GitHub Pages, GitHub z bezpečnostních důvodů zaznamená tvoji IP adresu. O sdílení reportu rozhoduješ zvlášť. Ke schránce mohou mít přístup další aplikace a externí agent může data odeslat jinam."]},
  {group:"code",title:["Do I need AI to start?","Potřebuji k analýze AI?"],
    match:[
      /\b(?:without|bez) (?:a |an )?(?:ai\b|model|qwen|deepseek|umele inteligence|stahovani model)/,
      together(model, /\b(?:refus|declin|skip\b|opt out|say no|said no|don t (?:want|download|install)|no download|nestahn|nenainstal|odmit|preskoc|nechci|nedam|nesouhlas|nepovol|zamit|bez souhlasu|without consent)/),
      together(model, /\b(?:must i|do i have to|musim|mam povinnost)\b/, /\b(?:install|download|instal|nainstal|stah)/),
      together(model, /\b(?:mandatory|povinn\w*)\b/),
      /\b(?:model|ai|qwen)\b (?:is )?(?:required|necessary|needed|nutn[ayoe]|potrebn[ayoe])\b/,
      /\b(?:do i need|do i have to|must i) (?:to )?(?:download |install )?(?:an? )?(?:ai\b|qwen|model)/,
      /\b(?:potrebuj[iu]|musim|nutn[aeoy]) (?:stahovat |stahnout |na zip |pro zip |k analyze |k rozboru )?(?:ai\b|qwen|model|umelou inteligenci)/,
      /(?:refus|declin|odmit).*(?:povolen|souhlas)/
    ],
    main:"source-title",body:[
      "You can decline AI. The editor, ZIP checks and this guide work without a model or MCP. Use Paste code or Open file or ZIP. For offline use, wait for Offline ready before disconnecting. Only optional model reviews need a model.",
      "AI můžeš odmítnout. Editor, kontrola ZIPu i nápověda fungují bez modelu a bez MCP. Zvol Paste code nebo Open file or ZIP. Před odpojením počkej na Offline ready. Model potřebuješ jen pro volitelnou kontrolu pomocí AI."]},
  {group:"zip",title:["What did the scan miss?","Co kontrola nepokryla?"],
    match:[
      /(?:scan|analysis).*miss|\b(?:coverage|unchecked|fully parsed|text only)\b|pokryti|nepokryl|plne rozebr|textov[aey] kontrol/,
      /checked.*(?:fully analy|parsed)|zkontrolovan.*(?:analyzovan|rozebran)|nejsou.*rozebran/,
      /nezkontrol|nejsou zkontrol|nedokazal.*(?:over|zkontrol)/,
      /\b(?:didn t|did not|couldn t|could not|not) (?:you |sentinel )?(?:check|verify)/,
      together(/\b(?:check|inspect|analyz|scan|prosl|zkontrol|prover|kontrol)/,
        /\b(?:every (?:single )?file|all files|kazd\w* soubor|vsechn\w* soubor)/),
      together(archive, /\b(?:safe\b|bezpecn|incomplete|neupln|skipped|preskoc|indikator|nalez|trust|verit)/),
      together(/\b(?:scan|analysis|check|kontrol|zkontrol|analyz|rozbor)/,
        /\b(?:left out|excluded|omitted|not covered|as text|plain text|mimo|vynech|jako text)/)
    ],
    main:"archive-limitations",check:"zip",body:[
      "Zero indicators do not prove safety. In a ZIP, Files checked includes text-only checks and incomplete parses. Fully parsed counts only complete parses. Use Continue remaining for deferred files. Open View file results and What Sentinel did not verify for gaps. In the editor, Incomplete means the parser could have missed something.",
      "Ani nula nálezů nezaručuje bezpečnost. U ZIPu zahrnuje files checked i textovou kontrolu a neúplný rozbor. Fully parsed počítá jen úplné rozbory. Odložené soubory zkontroluj přes Continue remaining. Podrobnosti najdeš ve View file results a What Sentinel did not verify. V editoru znamená Incomplete, že část kódu mohla kontrole uniknout."]},
  {group:"code",title:["What should I check before running it?","Co ověřit před spuštěním?"],
    match:[
      together(/\b(?:green|zelen\w*|low risk|nizk\w* rizik\w*|(?:zero|no) (?:signals|findings)|(?:nula|zadn\w*) nalez\w*)\b/,
        /\b(?:safe|guarantee|jistot|zaruk|ok\b|go ahead|proceed|trust|no risk|risk free|run|v pohode|v poradku|bezpec|bez rizik|nulov|spust|pustit|verit)/),
      /\b(?:low risk|no warnings|no signals)\b.*\brun\b|\bsafe\b.*(?:no warnings|no signals)|(?:zadn|nejsou|bez).*varovani/,
      /\b(?:can|should|may) i (?:safely )?(?!run (?:qwen|deepseek|mcp|offline|an? model)\b)(?:run|execute|install this program)\b/,
      /before (?:i )?(?:run|execut|install)|safe to (?:install|run|execute)/,
      /(?:program|project|script|code|github|low risk).*\bsafe\b/,
      /\btrust\b.*(?:repo|script|code|program)|nothing.*(?:flagged|found|detected)/,
      /\b(?:muzu|mohu|mam|smim|verit)\b.*\b(?:spustit|pustit)(?! (?:qwen|deepseek|mcp|offline|model)\b)|pred (?:spusten|instalac)/,
      /bezpecn.*(?:instalov|spustit|projekt|program)|(?:projekt|program|kod|riziko|skript).*bezpecn/
    ],
    main:"tab-button-signals",body:[
      "Low risk or zero signals cannot prove a program is safe. Check that the result belongs to your code, not an example. Verify the source and review incomplete checks, install scripts and requested permissions. If a file or network operation in Signals is unexpected, find out why before running anything.",
      "Nízké riziko ani nula signálů nezaručují bezpečnost. Ověř, že výsledek patří tvému kódu, ne ukázce. Zkontroluj původ, neúplné rozbory, instalační skripty a požadovaná oprávnění. Pokud v Signals vidíš nečekanou práci se soubory nebo sítí, před spuštěním zjisti proč."]},
  {group:"code",title:["What could the program do?","Co může program dělat?"],
    match:[
      programTransfer,
      /what (?:can|could|does|will).*(?:program|code|script|app).*\bdo\b/,
      /\b(?:access|read|write|change|delete) (?:to )?(?:my |the )?files?\b/,
      /\b(?:can|could|will).*\baccess\b/,
      together(program, /\b(?:internet|network|online|remote server|sit\b|siti\b|server)/,
        /\b(?:talk|communicat|connect|contact|send|access|use|reach|pripoj|komunik|odesil|posila|pristup|pouziv)/),
      together(/\b(?:camera roll|gallery|galeri|photos?|pictures?|images?|documents?|contacts?|fotk|fotograf|obrazk|dokument|kontakt)/,
        /\b(?:read|access|open|look through|delete|change|write|dostane|hrabat|prohliz|pristup|cist|precist|cte|smaz|menit|otevr)/),
      /(?:co|cemu).*(?:program|kod|skript|aplikac).*(?:dokaz|dela|umi|pristup)/,
      /\bco\b.*(?:dela|umi|dokaz).*(?:program|kod|skript|aplikac)|k cemu.*pristup|co to (?:dokaze|dela)/,
      /(?:computer|device|script|program).*(?:touch|access)|kam.*(?:skript|program|kod).*(?:sahnout|pristup)/,
      /(?:cist|menit|mazat|zapisovat).*soubor|\bpripoji se.*internet|(?:will|can) it connect to the internet/
    ],
    main:"tab-button-facts",body:[
      "For code in the editor, open Facts. Look for File calls, Network calls and Process calls. These are clues about possible actions. Signals can point to the relevant lines. The scan does not run the program or know its actual permissions. Missing entries cannot rule out access. Check the permissions on the device too.",
      "U kódu v editoru otevři Facts. File calls ukazují práci se soubory, Network calls se sítí a Process calls spouštění procesů. V Signals můžeš najít příslušné řádky. Kontrola program nespouští a nezná jeho skutečná oprávnění. I když položka chybí, přístup nelze vyloučit. Ověř oprávnění také v zařízení."]},
];

// Specific questions precede general terms. Matching is local, independent of UI language.
export const topics: Topic[] = [
  ...decisionTopics,
  {group:"compare",title:["Why is everything added or removed?","Proč se změnilo úplně všechno?"],
    match:/folder|slozk|vetev|vetv|branch|everything.*(add|remove|chang)|vsechno.*(pridan|smazan|zmen)|vsechny soubory.*zmen|github|obalov|root path/,
    main:"compare-title",body:[
      "GitHub downloads often start with different folder names. Compare the full paths first. If both folders wrap the same project, choose Compare inside folders. Original paths stay visible. Compare full paths reverses this.",
      "ZIPy z GitHubu mívají různě pojmenované hlavní složky. Nejdřív porovnej celé cesty. Když obě složky obalují stejný projekt, použij Compare inside folders. Původní cesty zůstanou vidět. Zpět se vrátíš přes Compare full paths."]},
  {group:"compare",title:["Find an unchanged file","Nemůžu najít nezměněný soubor"],
    match:/filter|filtr|unchanged|nezmenen|nenajd|nemuzu najit|cannot find|can t find|same bytes|vyhled|search/,
    main:"compare-title",body:[
      "Open the file-by-file comparison. Search uses the current filter. Pick All path groups to include identical files, or show the matches hidden by the filter. Same bytes says nothing about permissions or who published a file.",
      "Rozbal podrobnosti porovnání. Hledání respektuje aktivní filtr. Zvol All path groups nebo zobraz skryté shody. Same bytes znamená stejný obsah, o oprávněních ani původu nic neříká."]},
  {group:"compare",title:["Changed lines and Unknown","Změněné řádky a stav Unknown"],
    match:/\bdiff\b|changed lines|zmenene radky|nahled|unknown|neznamy vysledek|prohoz|prohod|swap/,
    main:"compare-title",body:[
      "Expand Changed lines on a changed text file. Minus shows the older line and plus the newer one. Large or binary changes may lack a preview. Unknown means the bytes or path could not be verified. Swap ZIPs reverses the direction.",
      "U změněného textu rozbal Changed lines. Minus ukazuje původní řádek, plus nový. U velkých nebo binárních změn může náhled chybět. Unknown znamená neověřenou cestu nebo obsah. Swap ZIPs prohodí směr porovnání."]},
  {group:"compare",title:["Compare two ZIPs","Jak porovnat dva ZIPy?"],
    match:/compar|compair|porovn|porvnat|dva zip|dve verze|dvou zip|2 zip|two zip|rozdil/,
    main:"compare-title",body:[
      "Choose the older ZIP first, then the newer one. Use Compare locally. Added belongs to the newer version. Removed belongs to the older one. A rename can appear as both. This compares file contents. Program behavior can still differ.",
      "Vyber nejdřív starší ZIP, potom novější a stiskni Compare locally. Added označuje přírůstky, Removed odstraněné soubory. Přejmenování může vypadat jako obě změny současně. Kontroluje se obsah souborů. Chování programu je potřeba ověřit zvlášť."]},
  {group:"mcp",title:["Switch between MCP and a model","Jak přepnout mezi MCP a modelem?"],
    match:/paus.*(mcp|ai)|mcp.*paus|pozastav.*(ai|mcp)|resume browser|zam[e]?k|\block\b|busy|prepn|blokuj|unload|uvolni|switch/,
    main:"mcp-review-pause",runner:"model-unload",check:"pause",body:[
      "Save your review and use Unload / cancel in the model tab. On the main page choose Pause browser AI for MCP and keep it open. After using the agent, select Resume browser AI in that tab. The pause does not stop external apps.",
      "Ulož si výsledek a na stránce modelu zvol Unload / cancel. Na hlavní stránce stiskni Pause browser AI for MCP a kartu nezavírej. Po práci s agentem tam zvol Resume browser AI. Pozastavení neřídí externí aplikace."]},
  {group:"mcp",title:["Set up MCP offline","Jak připravit MCP offline?"],
    match:/mcp|agent|claude|cursor|stdio|vs code|vscode/,
    main:"mcp-offline",body:[
      "Select Enable MCP setup and review permissions. Prepare Node, the MCP package and your client while online. In the offline guide, select your client and enter the paths on your own device. Review the configuration before installing it. Restart the client and test analyze_file locally. A cloud client may still need a connection.",
      "Zvol Enable MCP setup a přečti si podmínky. Připrav si online Node, balíček MCP a klienta. V návodu na hlavní stránce vyber klienta a vyplň místní cesty. Před instalací konfiguraci zkontroluj. Restartuj klienta a vyzkoušej analyze_file. Cloudový klient může dál potřebovat síť."]},
  {group:"models",title:["Review a report with a model","Jak předat výsledek modelu?"],
    match:/prompt|report.*model|model.*report|zip.*\bai\b|\bai\b.*zip|review locally|predat|shrnuti|summary|odmitl|rejected/,
    main:"local-ai",runner:"paste-report",body:[
      "Review Enable AI tools first. For code use Copy offline AI prompt. For ZIP use Copy path-free agent summary. In the model tab load a verified file, paste the report and choose Review locally. A model ranks existing findings. If it has nothing to rank or its output is rejected, Sentinel can show its own review.",
      "Nejdřív si přečti podmínky v Enable AI tools. Pro kód použij Copy offline AI prompt, pro ZIP Copy path-free agent summary. Na stránce modelu načti ověřený soubor, vlož report a zvol Review locally. Model řadí existující nálezy. Pokud není co řadit nebo se odpověď odmítne, Sentinel může zobrazit vlastní shrnutí."]},
  {group:"models",title:["GGUF will not load","GGUF se nenačte"],
    match:/gguf|wrong size|checksum.*model|load model|model.*(load|chyba|nejde|nefung|nenaci)|nejde.*model|velikost model/,
    main:"open-local-models",runner:"model-file",body:[
      "Match the selected profile to its exact pinned GGUF release. A file with a similar name can have a different size or checksum. Check that the download finished. Select the matching file again and use Verify and load model. Keep a copy of your report before leaving.",
      "Vyber profil odpovídající přesně nabízenému souboru GGUF. Podobně pojmenovaná verze může mít jinou velikost nebo kontrolní součet. Ověř dokončení stahování, znovu vyber soubor a zvol Verify and load model. Před odchodem si ulož report."]},
  {group:"models",title:["Browser AI unavailable","Proč chybí AI v prohlížeči?"],
    match:/browser ai|built in|gemini|nano\b|ai.*prohlizec|window ai|ai unavailable/,
    main:"local-ai",body:[
      "Browser AI depends on support in your browser and its installed model. After an analysis, choose Enable AI tools, then Check model. The separate GGUF runner is another option. The editor, ZIP checks and this guide work without either.",
      "Vestavěná AI závisí na podpoře prohlížeče a jeho modelu. Po analýze zvol Enable AI tools a pak Check model. Samostatnou možností je stránka modelů GGUF. Editor, ZIP i tato nápověda fungují bez obou."]},
  {group:"offline",title:["Prepare the model engine","Příprava enginu pro modely"],
    match:/engine|runtime|engin|offline.*model|model.*offline|repair|opravit cache/,
    main:"offline-check",runner:"prepare",check:"engine",body:[
      "With a connection, open the model page and choose Prepare offline model engine. Verify both caches in Offline check. If needed, use the offered repair option online. Store your GGUF separately. The engine does not include model weights.",
      "Při připojení otevři stránku modelu a zvol Prepare offline model engine. V Offline check ověř obě cache. Je-li potřeba, použij online nabízenou opravu. Soubor GGUF ulož zvlášť, engine ho neobsahuje."]},
  {group:"models",title:["Which model fits my device?","Který model zvolit?"],
    match:/qwen|qw[e]?n|deep ?seek|coder|model|\bai\b|\bram\b|pamet|memory|bateri|teplot|battery|heating|slow|pomalu/,
    main:"offline-model-choice",runner:"model-select",body:[
      modelList("en")+"\n\nThese are file sizes. Running a model needs extra memory. Save work and close unused tabs. This guide uses no AI.",
      modelList("cs")+"\n\nJde o velikosti souborů. Běh modelu vyžaduje další paměť. Ulož práci a zavři nepotřebné karty. Tahle nápověda AI nepoužívá."]},
  {group:"offline",title:["Install or update the app","Instalace a aktualizace"],
    match:/instal|update|aktualiz|home screen|plochu|^pwa$/,
    main:"install-button",body:[
      "On the main page, open Install options or use your browser’s Add to Home Screen menu. Installation varies by browser. Save your work before applying an update. Check offline readiness again after reload.",
      "Na hlavní stránce otevři Install options nebo v nabídce prohlížeče zvol přidání na plochu. Postup závisí na prohlížeči. Před aktualizací ulož práci a po obnovení znovu ověř připravenost offline."]},
  {group:"offline",title:["Can I use airplane mode?","Můžu zapnout režim letadla?"],
    match:/off ?line|ofline|offlin|letadl|letov|airplane|flight|internet|bez site|bez dat|wifi|wi fi|cache|connection/,
    main:"offline-check",check:"core",body:[
      "On the main page open Offline check and choose Check again while online. Wait for Offline ready. This covers the editor and ZIP tools. Optional models need their own engine and a local file. Save your work, disconnect and try reopening the app before travelling.",
      "Na hlavní stránce otevři Offline check a při připojení stiskni Check again. Počkej na Offline ready. Tím je připravený editor a ZIP. Modely potřebují zvlášť engine a místní soubor. Před cestou ulož práci, odpoj síť a zkus aplikaci znovu otevřít."]},
  {group:"zip",title:["Why did the ZIP stop?","Proč se ZIP zastavil?"],
    match:/paus|zastav|nedokon|zasek|pokrac|stuck|stop|partial|batch|resume|continue|davk|100 soubor|100 files|po stovce|po stu souborech|zbyva|zbyl|stav zip|zip status/,
    main:"archive-resume",check:"zip",body:[
      "Each batch handles up to 100 eligible files. Use Continue remaining to keep earlier results and process the next batch. Analyze again starts over. If only the inventory is visible, use Analyze candidates first.",
      "Jedna dávka zpracuje nejvýš 100 vhodných souborů. Continue remaining zachová dosavadní výsledky a spustí další dávku. Analyze again začíná znovu. Pokud vidíš jen seznam, zvol nejprve Analyze candidates."]},
  {group:"zip",title:["Skipped, failed or unreadable files","Přeskočené soubory a chyby ZIPu"],
    match:/^skip$|skipped|skip.*(?:files?|zip|entry)|failed|preskoc|vynech|limit|too large|too big|prilis vel|poskoz|damaged|corrupt|broken zip|unreadable|zip.*(error|nejde|chyba)|(nejde|chyba).*zip|rozbal|encrypted|\btgz/,
    main:"archive-title",check:"zip",body:[
      "Use a ZIP up to 16 MiB and 1,000 entries including folders. Keep each file within 2 MiB. Export source without dependencies or build output. Budget skips may resume. An unreadable archive needs a fresh export. Check coverage even when the scan finishes.",
      "ZIP může mít nejvýš 16 MiB a 1 000 položek včetně složek. Jednotlivý soubor do 2 MiB. Zkus export bez závislostí a sestavených výstupů. Po vyčerpání dávky můžeš pokračovat. Nečitelný archiv vytvoř znovu. I po dokončení ověř pokrytí."]},
  {group:"zip",title:["Verify a checksum","Jak ověřit kontrolní součet?"],
    match:/sha ?256|checksum|integrit|kontrolni soucet|hash/,
    main:"archive-integrity-run",body:[
      "Open a ZIP with a supported checksum list. Choose Verify SHA-256. A match confirms agreement with the listed bytes. It does not establish who created the list or whether the project is safe.",
      "Otevři ZIP s podporovaným seznamem kontrolních součtů a zvol Verify SHA-256. Shoda potvrzuje soulad s uvedenými hodnotami. Neprokazuje autora seznamu ani bezpečnost projektu."]},
  {group:"zip",title:["Open a ZIP project","Jak otevřít ZIP?"],
    match:/zip|zpi\b|archiv|project|projekt/,
    main:"archive-title",check:"zip",body:[
      "Choose Open ZIP. Automatic analysis is on by default. To inspect just the inventory, turn it off first. Review the number fully parsed as well as the number checked. Text checks are more limited than a full parse.",
      "Zvol Open ZIP. Automatická analýza je ve výchozím stavu zapnutá. Pro pouhý seznam ji předem vypni. Porovnej počty fully parsed a files checked. Textová kontrola má užší rozsah než úplný rozbor."]},
  {group:"code",title:["Read signals and risk","Jak číst signály a riziko?"],
    match:/signal|risk|rizik|critical|kritic|nale[z]|finding|bezpecn|safe\b|incomplete|warning|vysled|result/,
    main:"tab-button-signals",body:[
      "Open Signals after analysis and choose a finding to locate its line when available. Check what the code does there. A signal is a reason to look closer. Incomplete means coverage is limited. A clean report cannot prove safety.",
      "Po analýze otevři Signals a vyber nález. Pokud má číslo řádku, editor ho zvýrazní. Ověř, co tam kód dělá. Signál je podnět ke kontrole. Incomplete znamená omezené pokrytí. Ani nulový počet signálů nezaručuje bezpečnost."]},
  {group:"code",title:["What is Compact IR?","Co je Compact IR?"],
    match:/compact|\bir\b|json|facts|token/,
    main:"tab-button-ir",body:[
      "Compact IR is a structured description of the analysis. Open Facts for a quick overview or Compact IR for JSON. After editing, run the analysis again before copying. Inspect the content before sharing.",
      "Compact IR je strukturovaný popis výsledku. Pro stručný přehled otevři Facts, pro JSON zvol Compact IR. Po úpravě kódu ho před kopírováním znovu analyzuj. Před sdílením obsah zkontroluj."]},
  {group:"code",title:["Keep work or fix pasting","Uložení práce a vkládání"],
    match:/uloz|save|lost|zmiz|clipboard|paste|schrank|kopir|vloz|soukrom|privacy|reload|obnov/,
    main:"paste-code",runner:"report",body:[
      "If a paste button is blocked, paste directly into the field. Save a separate copy before reloading. The editor and model report are session-only. Offline caching stores only the app files. Clipboard contents are controlled by your device.",
      "Když tlačítko pro vložení nefunguje, vlož obsah přímo do pole. Před obnovením si práci ulož zvlášť. Editor a report modelu platí jen pro aktuální relaci. Offline cache ukládá aplikaci, ne zálohu práce. Schránku spravuje zařízení."]},
  {group:"code",title:["Analyze code on a phone","Jak analyzovat kód na mobilu?"],
    match:/code|kod|editor|analy|python|\brust\b|javascript|typescript|tsx|language|jazyk|start|zac[ií]t|fullscreen|full screen|obrazovk|keyboard|klaves/,
    main:"analyze-button",body:[
      "Pick JavaScript, TypeScript, TSX, Python or Rust. Paste up to 2 MiB of UTF-8 code. After changes press Analyze locally or Ctrl / ⌘ + Enter. In Full screen, use Edit or the keyboard control to type. On mobile, tap the editor or example result to see the report.",
      "Vyber JavaScript, TypeScript, TSX, Python nebo Rust. Vlož nejvýš 2 MiB textu UTF-8. Po úpravě zvol Analyze locally nebo Ctrl / ⌘ + Enter. V režimu Full screen piš přes Edit nebo ikonu klávesnice. Na mobilu klepni na výsledek editoru nebo ukázky."]}
];

export function findTopic(question: string) {
  const key = question.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").replace(/[^a-z0-9]+/g," ").trim();
  const words = key.replace(/\bsentinel ir\b/g,"sentinel");
  return topics.find(({match}) => match instanceof RegExp
    ? match.test(words)
    : match.some(rule => typeof rule === "function" ? rule(words) : rule.test(words)));
}
