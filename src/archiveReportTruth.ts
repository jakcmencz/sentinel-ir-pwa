// An imported, path-free ZIP report is untrusted metadata, even if it has a
// well-formed UUID. Consistency checks reject impossible claims but cannot
// authenticate a report. Retain the producer's uncertainty without carrying
// paths, evidence, arbitrary keys or source strings across the AI boundary.
export type RiskTotals = Record<"critical"|"high"|"medium"|"low"|"unknown",number>;
type Coverage = {totalFiles:number;complete:number;incomplete:number;textChecked:number;inspected:number;failed:number;skipped:number;notEligible:number;notProcessed:number};
type ReviewRow = {inventoryStatus?:string;analysisStatus:string;risk?:string;engineHint?:string;signalCount:number;promptCount:number;promptCapped?:boolean;fallbackCapabilityCount?:number};
export type ArchiveTruth = {
  completeRisks?:RiskTotals;
  limitations?:{cappedTextChecks?:number;omittedSignalDetails?:number};
};
const levels=["critical","high","medium","low","unknown"] as const;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const int=(v:unknown,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max;

export function validateArchiveTruth(v:Record<string,unknown>, c:Coverage, review:ReviewRow[], rawReviewLength:number):ArchiveTruth|null {
  const total=c.totalFiles, processed=c.inspected+c.failed+c.skipped;
  // The current ZIP reader bounds outer entries plus expanded members to
  // 1,000 (including directories and expanded containers).
  if(total>1000||!int(v.blockedEntries,c.notEligible)||!int(v.pathWarningFiles,total))return null;
  if(record(v.coverage)){
    const directories=v.coverage.directories,expanded=v.coverage.expandedArchives;
    if(directories!==undefined&&!int(directories,1000)||expanded!==undefined&&!int(expanded,16))return null;
    if(total+(typeof directories==="number"?directories:0)+(typeof expanded==="number"?expanded:0)>1000)return null;
  }
  if(v.inventoryWarnings!==undefined&&(!int(v.inventoryWarnings,total)||v.inventoryWarnings<Math.max(v.blockedEntries,v.pathWarningFiles)||v.inventoryWarnings>v.blockedEntries+v.pathWarningFiles))return null;
  if(v.scan==="idle"&&processed!==0 || v.scan==="finished"&&(c.notProcessed!==0||c.skipped!==0))return null;
  const totalReview=v.totalReviewEntries as number;
  if(totalReview<Math.max(c.incomplete+c.failed,v.blockedEntries,v.pathWarningFiles)||rawReviewLength!==Math.min(totalReview,100) || (v.omittedReviewEntries!==undefined && v.omittedReviewEntries!==totalReview-rawReviewLength))return null;
  const available:Record<string,number>={Complete:c.complete,Incomplete:c.incomplete,"Text checked":c.textChecked,Failed:c.failed,Skipped:c.skipped,"Not processed":c.notProcessed,"Not eligible":c.notEligible};
  const represented=new Map<string,number>();
  const rowRisks:RiskTotals={critical:0,high:0,medium:0,low:0,unknown:0};
  let minSignalFiles=0,minPromptFiles=0,minIndicatorFiles=0,minSignals=0,minPrompts=0,minCapped=0;
  for(const row of review){
    if(row.inventoryStatus!==undefined&&(row.inventoryStatus==="Candidate")===(row.analysisStatus==="Not eligible"))return null;
    const count=(represented.get(row.analysisStatus)||0)+1;
    represented.set(row.analysisStatus,count);
    if(count>(available[row.analysisStatus]??0))return null;
    if(row.analysisStatus==="Complete"){
      if(!row.risk)return null;
      rowRisks[row.risk as keyof RiskTotals]++;
    }
    const fallback=row.fallbackCapabilityCount;
    if(fallback!==undefined&&!int(fallback,30))return null;
    if(["Skipped","Not processed","Not eligible"].includes(row.analysisStatus)&&(row.signalCount||row.promptCount||row.promptCapped||row.engineHint||fallback))return null;
    if(row.analysisStatus==="Complete"&&fallback)return null;
    minSignals+=row.signalCount; minPrompts+=row.promptCount;
    if(row.signalCount)minSignalFiles++;
    if(row.promptCount)minPromptFiles++;
    if(row.signalCount||row.promptCount||row.engineHint==="critical"||row.engineHint==="high"||fallback)minIndicatorFiles++;
    if(row.promptCapped)minCapped++;
  }
  if(rawReviewLength===totalReview&&((represented.get("Incomplete")||0)!==c.incomplete||(represented.get("Failed")||0)!==c.failed||(represented.get("Not eligible")||0)<v.blockedEntries))return null;
  if(!record(v.indicators))return null;
  const i=v.indicators;
  if(!int(i.filesWithIndicators,processed)||i.filesWithIndicators<minIndicatorFiles||
    !int(i.promptFiles,processed)||i.promptFiles<minPromptFiles||i.promptFiles>i.filesWithIndicators)return null;
  const aggregateFields=[["engineSignals",minSignals],["promptMatches",minPrompts]] as const;
  for(const [key,min] of aggregateFields)if(i[key]!==undefined&&(!int(i[key],Number.MAX_SAFE_INTEGER)||i[key]<min))return null;
  if(i.engineSignalFiles!==undefined&&(!int(i.engineSignalFiles,i.filesWithIndicators)||i.engineSignalFiles<minSignalFiles))return null;
  if(i.cappedTextFiles!==undefined&&(!int(i.cappedTextFiles,processed)||i.cappedTextFiles<minCapped))return null;

  const truth:ArchiveTruth={};
  if(record(v.coverage)&&v.coverage.completeRisks!==undefined){
    const counts=v.coverage.completeRisks;
    if(!record(counts)||levels.some(k=>!int(counts[k],c.complete)))return null;
    const histogram=Object.fromEntries(levels.map(k=>[k,counts[k]])) as RiskTotals;
    if(Object.values(histogram).reduce((a,b)=>a+b,0)!==c.complete||levels.some(k=>rowRisks[k]>histogram[k])||totalReview<c.incomplete+c.failed+c.complete-histogram.low)return null;
    if(rawReviewLength===totalReview&&levels.some(k=>k!=="low"&&rowRisks[k]!==histogram[k]))return null;
    truth.completeRisks=histogram;
  }
  if(v.limitations!==undefined){
    if(!record(v.limitations))return null;
    const l=v.limitations;
    // Legacy producers may omit newer counters. Do not silently fill
    // missing uncertainty with zero. Reject a present but contradictory one.
    if(l.noSuccessfulContentCheck!==undefined&&l.noSuccessfulContentCheck!==total-c.inspected||
      l.incompleteParses!==undefined&&l.incompleteParses!==c.incomplete||
      l.textOnlyChecks!==undefined&&l.textOnlyChecks!==c.textChecked||
      l.blockedFiles!==undefined&&l.blockedFiles!==v.blockedEntries||
      l.unsupportedFiles!==undefined&&!int(l.unsupportedFiles,c.notEligible)||
      l.cappedTextChecks!==undefined&&(!int(l.cappedTextChecks,processed)||l.cappedTextChecks<minCapped||
        i.cappedTextFiles!==undefined&&l.cappedTextChecks!==i.cappedTextFiles)||
      l.omittedSignalDetails!==undefined&&!int(l.omittedSignalDetails,processed))return null;
    truth.limitations={
      cappedTextChecks:int(l.cappedTextChecks,processed)?l.cappedTextChecks:int(i.cappedTextFiles,processed)?i.cappedTextFiles:undefined,
      omittedSignalDetails:int(l.omittedSignalDetails,processed)?l.omittedSignalDetails:undefined
    };
  }else if(int(i.cappedTextFiles,processed))truth.limitations={cappedTextChecks:i.cappedTextFiles};
  return truth;
}
