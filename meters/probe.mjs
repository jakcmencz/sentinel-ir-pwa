// Test build only. Observe the runtime API without changing the model's prompt or result.
export function classify(raw, ids) {
  if (typeof raw !== 'string' || raw.length > 512) return 'format';
  const compact = raw.replace(/[ \t\r\n]/g, '');
  if (!/^\{"focus":\[(?:[0-9]+(?:,[0-9]+)*)?\]\}$/.test(compact)) return 'format';
  let focus;
  try { focus = JSON.parse(raw).focus; } catch { return 'format'; }
  if (focus.length > 5 || !focus.length) return 'count';
  if (new Set(focus).size !== focus.length) return 'duplicate';
  return focus.every(i => Number.isSafeInteger(i) && ids.includes(i)) ? 'valid' : 'unknownId';
}

export function makeProbe(target = globalThis) {
  const meter = {starts:0, active:0, peak:0, hidden:0, loads:0, exits:0,
    invalidPrompt:0, marker:0, replies:0, aborted:0, errors:0, last:null};
  const snapshot = () => ({...meter});
  Object.defineProperty(target, '__observeIR', {value:snapshot});
  return function attach(proto) {
  for (const [method,counter] of [['loadModel','loads'],['exit','exits']]) {
    const original = proto[method];
    if (typeof original !== 'function') throw Error('Unsupported runtime '+method);
    proto[method] = function(...args) {
      meter[counter]++;
      return original.apply(this,args);
    };
  }
  const infer = proto.createChatCompletion;
  if (typeof infer !== 'function') throw Error('Missing inference boundary');
  proto.createChatCompletion = async function(...args) {
    meter.starts++;
    meter.peak = Math.max(meter.peak, ++meter.active);
    if (target.document.hidden) meter.hidden++;
    const req = args[0];
    const ids = req?.response_format?.json_schema?.schema?.properties?.focus?.items?.enum;
    if (JSON.stringify(req?.messages ?? []).includes('ORCHID_7429')) meter.marker++;
    if (!Array.isArray(ids) || !ids.length || req?.messages?.length !== 1 ||
        req.messages[0]?.role !== 'user' || req.max_tokens !== 96 || req.tools) meter.invalidPrompt++;
    try {
      const result = await infer.apply(this,args);
      const raw = result?.choices?.[0]?.message?.content;
      meter.last = classify(raw, Array.isArray(ids) ? ids : []);
      meter.replies++;
      if (typeof raw === 'string' && raw.includes('ORCHID_7429')) meter.marker++;
      return result;
    } catch (error) {
      if (req?.abortSignal?.aborted) meter.aborted++;
      else meter.errors++;
      throw error;
    } finally { meter.active--; }
  };
  };
}
