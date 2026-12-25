type Entry = { name: string; size: number | null; status: string };
type InventoryReply = { type: "inventory"; files: Entry[]; directories: number } | { type: "error"; message: string };

const ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;
const PAGE_SIZE = 25;
const TIMEOUT_MS = 20_000;

export function setupArchiveInventory(baseUrl: string): (file: File, navigate?: boolean) => void {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const panel = $("archive-panel");
  const input = $<HTMLInputElement>("archive-input");
  const clear = $<HTMLButtonElement>("archive-clear");
  const state = $("archive-status");
  const summary = $("archive-summary");
  const detail = $<HTMLDetailsElement>("archive-detail");
  const list = $("archive-list");
  const previous = $<HTMLButtonElement>("archive-prev");
  const next = $<HTMLButtonElement>("archive-next");
  const pageLabel = $("archive-page");
  let entries: Entry[] = [];
  let page = 0;
  let worker: Worker | null = null;
  let timer: number | undefined;
  let revision = 0;

  function stop(): void {
    window.clearTimeout(timer);
    worker?.terminate();
    worker = null;
  }

  function reset(): void {
    revision++;
    stop();
    entries = [];
    page = 0;
    detail.open = false;
    detail.hidden = true;
    summary.hidden = true;
    summary.replaceChildren();
    list.replaceChildren();
    pageLabel.textContent = "";
    clear.hidden = true;
    panel.dataset.state = "idle";
    input.value = "";
  }

  function error(message: string): void {
    reset();
    panel.dataset.state = "error";
    state.textContent = message;
  }

  function renderPage(): void {
    list.replaceChildren();
    const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    page = Math.max(0, Math.min(page, pages - 1));
    for (const entry of entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.className = "archive-name";
      name.textContent = entry.name;
      const meta = document.createElement("span");
      meta.className = "archive-entry-meta";
      meta.textContent = (entry.size === null ? "Unknown size" : entry.size.toLocaleString() + " B") + " · " + entry.status;
      row.append(name, meta);
      list.append(row);
    }
    pageLabel.textContent = "Page " + (page + 1) + " of " + pages;
    previous.disabled = page === 0;
    next.disabled = page + 1 === pages;
  }

  function showInventory(files: Entry[], directories: number, archiveName: string): void {
    entries = files;
    const candidates = entries.filter(entry => entry.status === "Candidate").length;
    const headline = document.createElement("strong");
    headline.textContent = candidates + "/" + entries.length + " files are analysis candidates"
      + (entries.length ? " (" + Math.round(candidates * 100 / entries.length) + "%)" : "");
    const hint = document.createElement("p");
    hint.textContent = "0 files analyzed" + (entries.length ? " (0%)" : "")
      + " · " + (entries.length - candidates) + " not eligible · " + directories + (directories === 1 ? " folder" : " folders");
    const caution = document.createElement("p");
    caution.textContent = "This is an inventory of declared ZIP metadata, not a security analysis. Entry contents have not been opened.";
    summary.replaceChildren(headline, hint, caution);
    summary.hidden = false;
    detail.hidden = entries.length === 0;
    $("archive-detail-title").textContent = "View file inventory (" + entries.length + ")";
    state.textContent = entries.length ? "Inventory complete: " + archiveName + ". All code remains unopened." : "No files in " + archiveName + ".";
    clear.textContent = "Clear inventory";
    panel.dataset.state = "done";
    renderPage();
  }

  function openArchive(file: File, navigate = false): void {
    reset();
    if (navigate) $("archive-title").scrollIntoView({ block: "start" });
    if (!/\.zip$/i.test(file.name)) { error("Choose a .zip file. RAR and other archives are not supported yet."); return; }
    if (file.size > ARCHIVE_MAX_BYTES) { error("ZIP exceeds the 16 MiB inventory limit."); return; }
    const token = revision;
    const archiveName = file.name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu, "\uFFFD").slice(0, 160);
    state.textContent = "Reading ZIP directory locally…";
    clear.hidden = false;
    clear.textContent = "Cancel inventory";
    panel.dataset.state = "running";
    try {
      const instance = worker = new Worker(new URL(baseUrl + "archive-worker.js", window.location.origin), { name: "sentinel-ir-archive" });
      timer = window.setTimeout(() => {
        if (token === revision) error("ZIP inventory timed out. Try a smaller archive.");
      }, TIMEOUT_MS);
      instance.onmessage = (event: MessageEvent<InventoryReply>) => {
        if (token !== revision) return;
        stop();
        if (event.data.type === "inventory") showInventory(event.data.files, event.data.directories, archiveName);
        else error(event.data.message);
      };
      instance.onerror = event => {
        event.preventDefault();
        if (token === revision) error("Could not start the ZIP inventory. Verify the offline cache and try again.");
      };
      instance.onmessageerror = () => {
        if (token === revision) error("Could not read the inventory response. Try again.");
      };
      instance.postMessage({ type: "inventory", file });
    } catch { error("Could not start the ZIP inventory. Verify the offline cache and try again."); }
  }
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) openArchive(file);
  });
  clear.addEventListener("click", () => { reset(); state.textContent = "Choose a ZIP to list its files locally."; });
  previous.addEventListener("click", () => { page--; renderPage(); });
  next.addEventListener("click", () => { page++; renderPage(); });
  return openArchive;
}
