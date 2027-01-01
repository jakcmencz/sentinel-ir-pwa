import { decisionTopics, findTopic, groups, topics, type Category, type Topic } from "./assistantGuide";

type ZipSnapshot = {
  state?: string; scan?: string; total: number; candidates: number; inspected: number;
  complete: number; incomplete: number; textChecked: number; failed: number; remaining: number;
};
type Scope = NonNullable<Topic["check"]>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  return node;
}

function button(label: string, action: () => void, cls = "") {
  const node = el("button",label,cls);
  node.type = "button";
  node.onclick = action;
  return node;
}

export function setupAssistant(zip?: () => ZipSnapshot) {
  const main = !!zip;
  let cs = false;
  const t = (en: string, cz: string) => cs ? cz : en;
  const text = (pair: [string,string]) => pair[cs ? 1 : 0];
  const byId = (id: string) => document.getElementById(id);
  const dialog = el("dialog");
  dialog.id = "assistant-panel";
  dialog.setAttribute("aria-labelledby","assistant-title");
  const launch = button("",open,"assistant-launch");
  launch.id = "assistant-open";
  // A fixed, original line icon. No icon fonts, remote images or generated markup.
  const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
  svg.setAttribute("viewBox","0 0 36 36");
  svg.setAttribute("aria-hidden","true");
  const path = document.createElementNS(svg.namespaceURI,"path");
  path.setAttribute("d","M5 9 3 3l9 4h12l9-4-2 7q3 3 2 10-1 8-10 8l-8 6v-6H12Q3 28 3 18q0-6 2-9ZM11 14v4m14-4v4m-10 4q3 2 6 0");
  svg.append(path);
  launch.append(svg);
  const help = button("",open,"assistant-help");
  for (const control of [help, launch]) {
    control.setAttribute("aria-haspopup","dialog");
    control.setAttribute("aria-controls",dialog.id);
  }
  document.querySelector(main ? ".topbar" : "main > header")?.append(help);
  document.body.append(launch,dialog);

  // Keep one stable anchor. Moving a floating control between gaps makes
  // it hard to follow on a phone. Suppress it if that fixed spot covers an
  // action; the in-flow header Help remains available at every page size.
  function placeLauncher(){
    if(document.hidden || dialog.open || !launch.offsetWidth) return;
    const rect=launch.getBoundingClientRect();
    const viewport=window.visualViewport;
    const offscreen=viewport && (viewport.scale!==1 || viewport.height<window.innerHeight-1 || Math.abs(viewport.offsetTop)>1);
    const controls=document.querySelectorAll("button,a[href],label,summary,input,textarea,select,[role=button],[role=tab],#archive-report-status");
    const blocked=offscreen || Array.from(controls).some(node=>{
      if(node===launch || dialog.contains(node)) return false;
      const b=node.getBoundingClientRect();
      return b.height && b.width && getComputedStyle(node).visibility==="visible" &&
        b.right>rect.left-5 && b.left<rect.right+5 && b.bottom>rect.top-5 && b.top<rect.bottom+5;
    });
    const visibility=blocked ? "hidden" : "";
    if(launch.style.visibility!==visibility) launch.style.visibility=visibility;
  }
  let pending:number|undefined, frame:number|undefined;
  function schedulePlacement(){
    window.clearTimeout(pending);
    if(frame!==undefined) cancelAnimationFrame(frame);
    frame=undefined;
    pending=undefined;
    if(document.hidden) return;
    // Coalesce viewport and body notifications outside observer delivery.
    pending=window.setTimeout(()=>{
      pending=undefined;
      frame=requestAnimationFrame(()=>{frame=undefined;placeLauncher();});
    },100);
  }
  window.addEventListener("scroll",schedulePlacement,{passive:true});
  window.addEventListener("resize",schedulePlacement);
  window.visualViewport?.addEventListener("resize",schedulePlacement,{passive:true});
  window.visualViewport?.addEventListener("scroll",schedulePlacement,{passive:true});
  document.addEventListener("focusout",schedulePlacement);
  document.addEventListener("visibilitychange",schedulePlacement);
  // Opening the ZIP <details> can change body height twice in one WebKit
  // rendering pass as its lazy rows arrive. Watch the changes that move
  // controls instead of participating in a body ResizeObserver delivery.
  // Exclude style so our own visibility write cannot schedule more work.
  const layout = new MutationObserver(() => {
    if (!dialog.open && pending === undefined && frame === undefined) schedulePlacement();
  });
  layout.observe(document.body, {
    childList:true, subtree:true, attributes:true, attributeFilter:["hidden","open","class"]
  });
  document.fonts?.addEventListener("loadingdone",schedulePlacement);
  window.addEventListener("pageshow",schedulePlacement);

  const bar = el("div","","sa-bar");
  const title = el("strong","Sentinel Assistant");
  title.id = "assistant-title";
  const subtitle = el("small");
  const brand = el("div");
  brand.append(title,subtitle);
  const language = button("",()=>{ cs=!cs; translate(); home(); });
  const close = button("×",()=>dialog.close(),"sa-close");
  bar.append(brand,language,close);
  const body = el("div","","sa-body");
  const answer = el("div","","sa-answer");
  answer.tabIndex = -1;
  answer.setAttribute("role","status");
  const choices = el("div","","sa-choices");
  const privacy = el("small");
  body.append(answer,choices,privacy);
  const form = el("form","","sa-form");
  form.autocomplete = "off";
  const input = el("input");
  input.id = "assistant-question";
  input.type = "text";
  input.maxLength = 200;
  input.autocomplete = "off";
  input.spellcheck = false;
  input.autocapitalize = "off";
  input.setAttribute("autocorrect","off");
  input.setAttribute("enterkeyhint","search");
  const send = el("button","↑","sa-primary");
  send.type = "submit";
  form.append(input,send);
  dialog.append(bar,body,form);

  function translate(){
    dialog.lang = help.lang = launch.lang = cs ? "cs" : "en";
    language.lang = cs ? "en" : "cs";
    help.textContent = t("Help","Nápověda");
    launch.title = t("Open Sentinel Assistant","Otevřít Sentinel Assistant");
    launch.setAttribute("aria-label",launch.title);
    subtitle.textContent = t("Offline guide · No AI","Offline návod · Bez AI");
    language.textContent = t("Česky","English");
    close.setAttribute("aria-label",t("Close guide","Zavřít nápovědu"));
    input.placeholder = t("Ask about Sentinel…","Otázka k Sentinelu…");
    input.setAttribute("aria-label",input.placeholder);
    send.setAttribute("aria-label",t("Find help","Najít radu"));
    privacy.textContent = t("Local keyword search. No history. Leave out code and personal details.",
      "Místní hledání podle slov. Bez historie. Nevkládej kód ani osobní údaje.");
  }
  function page(heading:string, description=""){
    input.value = "";
    choices.replaceChildren();
    answer.replaceChildren(el("h2",heading));
    if(description) answer.append(el("p",description));
    body.scrollTop = 0;
    if(dialog.open) answer.focus({preventScroll:true});
  }
  function option(label:string, action:()=>void, primary=false){
    choices.append(button(label,()=>{
      if(dialog.open) action();
    },primary ? "sa-primary" : ""));
  }
  function back(){
    option(t("All topics","Všechna témata"),()=>home());
  }
  function decisionMenu(primary=false){
    if(main) option(t("Before I run code…","Než něco spustím…"),()=>{
      page(t("What do you want to check?","Co chceš ověřit?"));
      for(const topic of decisionTopics) option(text(topic.title),()=>show(topic));
      back();
    },primary);
  }
  function home(unknown=false){
    page(unknown?t("I couldn't match that question.","Této otázce zatím nerozumím."):
      t("What do you need help with?","S čím potřebuješ pomoct?"),
      unknown?t("Pick a topic or try a shorter phrase.","Vyber téma nebo zkus kratší dotaz."):"");
    const order: Category[] = main ? ["code","zip","compare","offline","models","mcp"] : ["models","offline","mcp","code","zip","compare"];
    decisionMenu(true);
    for(const group of order) option(text(groups[group])+"  ›",()=>category(group));
    option(main?t("Why did my ZIP stop?","Proč se ZIP zastavil?"):t("Which model should I use?","Který model zvolit?"),
      ()=>show(findTopic(main?"zip stopped":"qwen3")!),true);
  }
  function category(group: Category){
    page(text(groups[group]));
    for(const topic of topics.filter(topic=>topic.group===group)){
      option(text(topic.title),()=>show(topic));
    }
    back();
  }
  function show(topic: Topic, allowCheck=true){
    const target = main ? topic.main : topic.runner;
    const scope = topic.check;
    page(text(topic.title),text(topic.body));
    if(allowCheck && scope && (main ? scope!=="engine" : scope==="engine")){
      option(t("Check status…","Zjistit stav…"),()=>consent(scope,topic),true);
    }
    if(target) option(t("Show me where","Ukaž mi jak"),()=>guide(target));
    else answer.append(el("small",main?t("Continue on the model page.","Pokračuj na stránce modelu."):
      t("This control is on the main Sentinel page.","Tento ovládací prvek je na hlavní stránce Sentinelu.")));
    decisionMenu();
    option(text(groups[topic.group]),()=>category(topic.group));
    back();
  }

  function consent(scope:Scope, topic:Topic){
    const fields = {
      zip:t("ZIP scan state and file counts","stav analýzy ZIPu a počty souborů"),
      core:t("the last core cache status","poslední stav cache jádra"),
      pause:t("this tab’s MCP pause flag","stav pozastavení pro MCP na této kartě"),
      engine:t("the model engine cache status","stav cache enginu modelů")
    };
    page(t("Allow one check?","Povolit jednu kontrolu?"),
      t("Read only ","Přečtu pouze ")+fields[scope]+t(" for this answer. No file names, code, clipboard, or reports. Nothing will start.",
      " pro tuto odpověď. Bez názvů, kódu, schránky a reportů. Nic nespustím."));
    option(t("Allow once","Povolit jednou"),()=>snapshot(scope),true);
    option(t("Just explain","Pouze vysvětlit"),()=>show(topic,false));
    option(t("Decline","Zamítnout"),()=>{page(t("No status was read.","Stav jsem nepřečetl."));back()});
  }

  function snapshot(scope: Scope){
    let target: string;
    let message: string;
    if(scope==="zip" && zip){
      const s=zip();
      target="archive-title";
      if(s.state==="error") message=t("The archive could not be opened. Check the ZIP format and size.","Archiv se nepodařilo otevřít. Zkontroluj formát a velikost ZIPu.");
      else if(s.state==="running") message=t("Reading the directory. Wait for the file list.","Načítá se seznam souborů. Počkej na dokončení.");
      else if(s.state!=="done") message=t("No archive is open. Choose Open ZIP.","Žádný archiv není otevřený. Zvol Open ZIP.");
      else {
        message=t("Checked","Zkontrolováno")+" "+s.inspected+"/"+s.total+" · "+t("fully parsed","plně rozebráno")+" "+s.complete+
          "\n"+t("Incomplete","Neúplný rozbor")+" "+s.incomplete+" · "+t("text only","jen text")+" "+s.textChecked+
          "\n"+t("Failed","Chyby")+" "+s.failed+" · "+t("ineligible","nevhodné ke kontrole")+" "+(s.total-s.candidates)+
          " · "+t("remaining","zbývá")+" "+s.remaining+"\n\n";
        if(!s.candidates) message+=t("No eligible files.","Žádné vhodné soubory.");
        else if(s.scan==="partial" && s.remaining){
          message+=t("Continue remaining keeps previous results.","Continue remaining zachová dosavadní výsledky.");
          target="archive-resume";
        } else if(s.scan==="idle"){
          message+=t("Inventory only. Choose Analyze candidates.","Zatím jen seznam. Zvol Analyze candidates.");
          target="archive-analyze";
        } else if(s.scan==="running") message+=t("A batch is running.","Dávka se právě zpracovává.");
        else if(s.complete<s.total) {
          message+=t("No files are waiting, but some files were not fully parsed. Review the file results and scan limits.",
            "Nic nečeká na kontrolu, ale některé soubory nemají úplný rozbor. Projdi výsledky souborů a omezení kontroly.");
          target="archive-limitations";
        } else message+=t("All files were parsed. This does not prove that the project is safe.",
          "Všechny soubory mají úplný rozbor. Bezpečnost projektu to nezaručuje.");
      }
    } else if(scope==="pause"){
      const state=byId("mcp-pause-status")?.dataset.state;
      target=state==="paused"?"mcp-review-resume":"mcp-review-pause";
      message=state==="paused"?t("This tab paused browser reviews for MCP.","Tato karta pozastavila kontroly pro MCP."):
        t("No confirmed pause here. Check the MCP controls and other tabs.","Tady není potvrzené pozastavení. Zkontroluj ovládání MCP a ostatní karty.");
    } else {
      const core=scope==="core";
      const ready=core?byId("offline-status")?.dataset.cache==="ready":byId("runtime-status")?.dataset.state==="ready";
      target=core?"offline-check":"prepare";
      message=core?(ready?t("Core ready for code and ZIP. The model engine is separate.","Jádro je připravené pro kód a ZIP. Engine modelů je zvlášť."):
        t("Core readiness unconfirmed. Open Offline check while connected.","Připravenost jádra není potvrzená. Při připojení otevři Offline check.")):
        (ready?t("Engine ready. You still need the matching GGUF file.","Engine je připravený. Ještě potřebuješ odpovídající GGUF."):
        t("Engine not confirmed. Check its preparation while online.","Engine není potvrzený. Ověř jeho přípravu online."));
      if(!core&&ready) target="model-select";
    }
    page(t("One-time snapshot","Jednorázový odečet"),message);
    option(t("Show me where","Ukaž mi jak"),()=>guide(target),true);
    back();
  }

  let marked:HTMLElement|undefined, timer:number|undefined;
  function unmark(){
    window.clearTimeout(timer);
    marked?.classList.remove("assistant-target");
    marked=undefined;
  }
  function guide(id:string){
    if (id.startsWith("mcp-") && byId("enable-mcp")?.getClientRects().length) id="enable-mcp";
    if (byId(id)?.closest("#model-controls[hidden]")) id="enable-models";
    const node=byId(id);
    const target=node instanceof HTMLDetailsElement ? node.querySelector("summary") : node;
    if(!target || !target.getClientRects().length || target.matches(":disabled")){
      page(t("Control unavailable","Ovládání teď není dostupné"),
        id.startsWith("archive-")?t("Open a ZIP first. If a batch is running, wait for it to finish.","Nejdřív otevři ZIP. Pokud dávka právě běží, počkej na dokončení."):
        t("Finish the current operation or check the prerequisites for this step.","Dokonči probíhající akci nebo ověř podmínky tohoto kroku."));
      if(id.startsWith("archive-"))option(t("Show ZIP section","Ukázat sekci ZIP"),()=>guide("archive-title"));
      back();
      return;
    }
    dialog.close();
    unmark();
    marked=target;
    if(!target.matches("button, input, select, summary, a, textarea, [tabindex]")) target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"center",behavior:"instant"});
    target.classList.add("assistant-target");
    timer=window.setTimeout(unmark,6000);
  }
  // On Android the software keyboard may resize only the visual viewport.
  // Leave native pinch zoom and panning alone.
  const viewport = window.visualViewport;
  function fitKeyboard(){
    if(!dialog.open || !viewport) return;
    // A real Android IME sometimes reduced the visual viewport by just
    // 64 CSS px without resizing the layout viewport. A heuristic 80px
    // threshold then put the composer below the visible screen. Use the
    // exact visual rectangle (allow one pixel of rounding), including pan.
    const layoutHeight=window.innerHeight;
    const visualBottom=viewport.offsetTop+viewport.height;
    if(viewport.scale!==1 || (viewport.height>=layoutHeight-1 && Math.abs(viewport.offsetTop)<=1)){
      dialog.style.removeProperty("bottom");
      dialog.style.removeProperty("max-height");
      return;
    }
    dialog.style.bottom=Math.ceil(Math.max(0,layoutHeight-visualBottom))+"px";
    dialog.style.maxHeight=Math.floor(viewport.height)+"px";
  }
  function open(){
    unmark();
    home();
    dialog.showModal();
    viewport?.addEventListener("resize",fitKeyboard);
    viewport?.addEventListener("scroll",fitKeyboard);
    fitKeyboard();
    answer.focus({preventScroll:true});
  }
  form.onsubmit=event=>{
    event.preventDefault();
    const topic=findTopic(input.value);
    if(topic) show(topic); else home(true);
  };
  function reset(){
    viewport?.removeEventListener("resize",fitKeyboard);
    viewport?.removeEventListener("scroll",fitKeyboard);
    dialog.style.removeProperty("bottom");
    dialog.style.removeProperty("max-height");
    input.value="";
    answer.replaceChildren();
    choices.replaceChildren();
  }
  dialog.onclose=()=>{if(!dialog.open){reset();schedulePlacement()}};
  window.addEventListener("pagehide",()=>{dialog.close();reset();unmark()});
  translate();
  placeLauncher();
}
