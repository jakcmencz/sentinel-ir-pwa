import { notices } from "./permissionText";

type Scope = "ai" | "mcp" | "models";
// Only the current document can hold a grant. No storage, URL or inter-tab messages.
const allowed = new Set<Scope>();
export function permitted(scope: Scope) { return allowed.has(scope); }

let showing = false;
let language = "en";
export function requestPermission(scope: Scope, activate: () => void) {
  if (window.top !== window || showing || allowed.has(scope)) return;
  const dialog = document.createElement("dialog");
  if (typeof dialog.showModal !== "function") return;
  showing = true;
  dialog.id = "permission-dialog";
  dialog.setAttribute("aria-labelledby", "permission-heading");
  const add = <K extends keyof HTMLElementTagNameMap>(tag: K, id: string) => {
    const node = document.createElement(tag);
    node.id = "permission-" + id;
    dialog.append(node);
    return node;
  };
  const title = add("h2", "heading");
  const select = add("select", "language");
  select.setAttribute("aria-label", "Language");
  for (const [code, row] of Object.entries(notices)) select.add(new Option(row[0], code));
  select.value = language;
  const description = add("p", "description");
  const risk = add("p", "risk");
  const label = add("label", "label");
  const check = document.createElement("input");
  check.type = "checkbox";
  check.autocomplete = "off";
  check.id = "permission-check";
  const terms = document.createElement("span");
  label.append(check, terms);
  const decline = add("button", "decline");
  const accept = add("button", "accept");
  decline.type = accept.type = "button";
  decline.autofocus = true;
  const name = scope === "mcp" ? "MCP" : scope === "models" ? "Qwen · DeepSeek" : "AI";
  let confirmed = false;
  function render() {
    language = select.value;
    const row = notices[language];
    dialog.lang = language;
    dialog.dir = ["ar","he","fa","ur"].includes(language) ? "rtl" : "ltr";
    title.textContent = name + " · " + row[1];
    description.textContent = row[scope === "mcp" ? 3 : 2];
    risk.textContent = row[4];
    terms.textContent = row[5];
    decline.textContent = row[6];
    accept.textContent = row[7];
    confirmed = check.checked = false;
    accept.disabled = true;
  }
  select.onchange = render;
  check.onclick = event => {
    confirmed = event.isTrusted && check.checked;
    accept.disabled = !confirmed;
  };
  const previous = document.activeElement;
  function dismiss() {
    dialog.close();
    dialog.remove();
    showing = false;
    if (previous instanceof HTMLElement) previous.focus({preventScroll:true});
  }
  decline.onclick = dismiss;
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  accept.onclick = event => {
    if (!event.isTrusted || !dialog.open || !confirmed || !check.checked || select.value !== language) return;
    dismiss();
    allowed.add(scope);
    activate();
  };
  render();
  document.body.append(dialog);
  dialog.showModal();
  dialog.scrollTop = 0;
}
