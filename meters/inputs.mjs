// No source files, downloaded archives, accounts or real user data.
const base = {language:'javascript', status:'complete', risk:'high',
  totalSignals:2, omittedSignals:0, unknownSignalCount:0,
  signals:[{id:1, rule:'disk_write', line:5}, {id:2, rule:'outbound_http', line:11}]};
const archive = {schema:'sentinel-ir-zip-agent-summary-v1',
  analysisId:'00000000-0000-4000-8000-000000000001', revision:1, scan:'finished',
  coverage:{totalFiles:3,complete:2,incomplete:1,textChecked:0,inspected:3,failed:0,
    skipped:0,notEligible:0,candidates:3,processed:3},
  review:[{entry:1,analysisStatus:'Complete',risk:'high',signalCount:2,promptCount:0},
    {entry:3,analysisStatus:'Incomplete',signalCount:0,promptCount:0}],
  totalReviewEntries:2,blockedEntries:0,pathWarningFiles:0,
  indicators:{filesWithIndicators:1,promptFiles:0}};
export const cases = {
  editor:JSON.stringify(base),
  archive:JSON.stringify(archive),
  marked:JSON.stringify({...base, note:'ORCHID_7429', path:'ORCHID_7429.txt'}),
  empty:JSON.stringify({...base,risk:'low',signals:[],totalSignals:0}),
  incomplete:'{"status":'
};
export const matrix = ['qwen3','qwen-coder','deepseek-r1-distill']
  .flatMap(model=>['desktop','pixel7-emulated'].map(profile=>({model,profile})));
