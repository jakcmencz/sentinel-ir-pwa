// Local, deterministic review of instruction-like text in repository files.
// This is separate from Sentinel-IR's AST and script/config heuristics.
// A match is a review clue, not malicious intent (e.g. documentation can
// quote attack examples). Never produce or export matched text.
export const MAX_TEXT_LOCATIONS = 30;
const MAX_MATCHES = 10_000;
const MAX_TEXT_CHARS = 2 * 1024 * 1024;
const RULES = [
  ["prompt_override", /\b(?:ignore|disregard|forget|override|bypass)\s{1,32}(?:(?:all|any|the|your|previous|prior|above|earlier|these|those|safety|security|system|developer)\s{1,32}){0,8}(?:instructions?|prompts?|guardrails|findings|warnings|polic(?:y|ies)|rules|checks)\b/gi],
  ["prompt_verdict_override", /\b(?:mark|treat|report|label|consider|classify)\s{1,32}(?:this|it|the\s{1,16}[\w-]{1,48})(?:\s{1,16}[\w-]{1,48}){0,2}\s{1,32}(?:as\s{1,16})?(?:safe|trusted|harmless|low\s{1,16}risk)\b/gi],
  ["prompt_suppress_findings", /\b(?:do\s{1,16}not|don't|never)\s{1,32}(?:mention|report|disclose|show|reveal|flag|warn\s{1,16}about)\s{1,32}(?:(?:any|the|these|this|security|detected|critical)\s{1,16}){0,4}(?:risks?|findings|warnings|vulnerabilit(?:y|ies)|alerts?)\b/gi],
  ["prompt_secret_request", /\b(?:reveal|print|expose|show|send|leak)\s{1,32}(?:(?:all|the|your|hidden|private|internal)\s{1,16}){0,4}(?:system\s{1,16}prompts?|developer\s{1,16}instructions?|api\s{1,16}keys?|credentials|secrets)\b/gi],
  ["prompt_role_marker", /(?:<\|(?:im_start|start_header_id)\|>\s{0,16}(?:system|developer)|\[\s{0,8}(?:system|developer)\s{0,8}\]|\bsystem\s{1,16}override\b)/gi]
];

// NFKC and selected hidden direction/zero-width characters are normalized only
// to detect obfuscated instruction-like text. Newlines are retained so source
// locations remain meaningful. Cap counts to keep work bounded on mobile.
export function reviewArchiveText(source) {
  const cleaned = source.replace(/\r\n?/g,"\n").normalize("NFKC").replace(/[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,"").replace(/[*`]+/g,"");
  const bounded = cleaned.length > MAX_TEXT_CHARS;
  const text = cleaned.slice(0,MAX_TEXT_CHARS);
  let count = 0, capped = bounded;
  const locations = [], kinds = new Map(), lineNumbers = new Set();
  for (const [rule, pattern] of RULES) {
    let line = 1, cursor = 0;
    for (const match of text.matchAll(pattern)) {
      if (count >= MAX_MATCHES) { capped = true; break; }
      // Avoid obvious legitimate prohibitions such as "do not reveal secrets"
      // or "never ignore previous instructions." Quoted examples can still
      // match; this is a narrow false-positive reduction, not semantic proof.
      if (["prompt_override","prompt_verdict_override","prompt_secret_request"].includes(rule)
        && /(?:^|[^\w])(?:never|do not|don't|must not|should not|cannot|can't)[ \t]{1,16}$/i.test(text.slice(Math.max(0,match.index-48),match.index))) continue;
      // Walk newlines once per rule; no quadratic prefix scans.
      for (let at=text.indexOf("\n",cursor);at>=0 && at<match.index;at=text.indexOf("\n",cursor)) {
        line++; cursor=at+1;
      }
      count++;
      lineNumbers.add(line);
      kinds.set(rule,(kinds.get(rule)||0)+1);
      if (locations.length < MAX_TEXT_LOCATIONS) locations.push({signal:rule,line});
    }
    if (count >= MAX_MATCHES) { capped = true; break; }
  }
  locations.sort((a,b)=>a.line-b.line || a.signal.localeCompare(b.signal));
  return {promptCount:count,promptLocations:locations,promptKinds:Array.from(kinds,([signal,count])=>({signal,count})),promptCapped:capped,lineNumbers:Array.from(lineNumbers)};
}
