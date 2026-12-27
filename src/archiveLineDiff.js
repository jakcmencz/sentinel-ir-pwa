// A bounded longest-common-subsequence preview. Byte comparison is authoritative.
// Limit both the per-pair matrix and cumulative work/output across the worker.
export function lineDiff(left, right, budget) {
  if (left.length + right.length > 65536 || !budget.lines) return;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  function lines(bytes) {
    const text = decoder.decode(bytes);
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(text.replaceAll("\r\n", "\n"))) return;
    return text.match(/[^\n]*\n|[^\n]+$/g) || [];
  }
  let a, b;
  try { a = lines(left); b = lines(right); } catch { return; }
  if (!a || !b || a.length + b.length > 2000) return;
  const width = b.length + 1, cells = (a.length + 1) * width;
  if (cells > 300000 || cells > budget.cells) return;
  budget.cells -= cells;
  const lcs = new Uint16Array(cells);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const k = i * width + j;
      lcs[k] = a[i] === b[j] ? 1 + lcs[k + width + 1] : Math.max(lcs[k + width], lcs[k + 1]);
    }
  }
  const changes = [];
  let length = 0;
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (a[i] === b[j]) { i++; j++; continue; }
    const k = i * width + j;
    const remove = j === b.length || (i < a.length && lcs[k + width] >= lcs[k + 1]);
    const line = remove ? a[i++] : b[j++];
    length += line.length;
    if (length > Math.min(16384, budget.chars) || changes.length >= Math.min(100, budget.lines)) return;
    const text = line.replace(/\r?\n$/, "").replace(/[\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu,
      c => "[U+" + c.charCodeAt(0).toString(16).toUpperCase() + "]");
    const ending = line.endsWith("\r\n") ? " [CRLF]" : line.endsWith("\n") ? "" : " [no final newline]";
    changes.push({ sign: remove ? "-" : "+", number: remove ? i : j, text: text + ending });
  }
  budget.lines -= changes.length;
  budget.chars -= length;
  return changes;
}
