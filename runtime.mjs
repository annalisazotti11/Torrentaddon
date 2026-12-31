// Catalog runtimes are minutes. File metadata and AIOStreams hints are seconds.
// Never infer either from the file size or an unlabelled indexer's duration.
export function runtimeMinutes(value){
  if(typeof value==='number')return value>0&&value<=1440 ? value : undefined;
  if(typeof value!=='string'||value.length>60)return;
  const raw=value.trim().toLowerCase();
  const mins=raw.match(/^(\d{1,4}(?:\.\d+)?)\s*(?:min(?:ute[s]?|uti)?\.?|m)?$/);
  if(mins)return runtimeMinutes(Number(mins[1]));
  const hours=raw.match(/^(?:pt)?(\d{1,2})\s*(?:h|hours?|ore)(?:\s*([0-5]?\d)\s*(?:m|min(?:utes?|uti)?)?)?$/);
  if(hours)return runtimeMinutes(+hours[1]*60+Number(hours[2]||0));
  const iso=raw.match(/^pt(\d{1,4})m$/);
  if(iso)return runtimeMinutes(+iso[1]);
  const clock=raw.match(/^(\d{1,2}):([0-5]\d):([0-5]\d)$/);
  if(clock)return runtimeMinutes(+clock[1]*60+ +clock[2]+ +clock[3]/60);
}

export const fileSeconds=value=>Number.isFinite(value)&&value>0&&value<=86400?value:undefined;

// Only the suffix is checked after title matching. A word like "Trailer" or
// "Extra" can be part of a legitimate film or series title.
const supplement=/(?:^|[^\p{L}\p{N}])(?:(?:trailers?|teasers?|samples?|preview|featurettes?|promo|sneak[ ._-]*peek|tv[ ._-]*spot|clip)(?:[ ._#-]*\d{1,3})?|extras?|bonus[ ._-]*(?:dis[ck]|features?|material|content|video)|making[ ._-]*of|behind[ ._-]*the[ ._-]*scenes|deleted[ ._-]*scenes?|scene[ ._-]*(?:tagliate|eliminate)|contenuti[ ._-]*speciali|anticipazioni|backstage|bloopers?|outtakes?|gag[ ._-]*reel|trailer[ ._-]*ufficiale|bande[ ._-]*annonce|тре[ий]леры?|тизер|сэмпл)(?:$|[^\p{L}\p{N}])/iu;
export function isSupplement(text){return supplement.test(String(text||''));}

export function previewName(title,remainder){
  const prefix=String(title).match(/^\s*(?:\[[^\]]{1,60}\]\s*){1,3}/)?.[0];
  return isSupplement(remainder)||isSupplement(prefix);
}

// An exact episode or film is a meaningful reference. Series averages, even
// when present, are weak evidence: finales, shorts and specials can vary a lot.
export function referenceFor(target){
  if(!target)return;
  const minutes=runtimeMinutes(target.runtimeMinutes);
  if(!minutes)return;
  const kind=target.type==='movie'?'movie':target.runtimeAverage?'average':'episode';
  const pilot=kind==='average'&&target.season===1&&target.episode===1;
  return {kind,minutes,...(pilot?{pilot:true}:{})};
}
export function fitsRuntime(reference,seconds,title=''){
  if(!fileSeconds(seconds)||!runtimeMinutes(reference?.minutes))return true;
  const {kind,minutes}=reference;
  const actual=seconds/60;
  if(kind==='average'){
    if(minutes>=15&&actual<Math.min(6,minutes*0.25))return false;
    // Allow double-length premieres. Never cap finales or specials by an average.
    return !reference.pilot||minutes<20||actual<=Math.max(100,minutes*2.15);
  }
  // Very short works and rounded catalog entries need an absolute tolerance.
  if(minutes<5)return true;
  const movie=kind==='movie';
  const low=Math.min(minutes*(movie?0.80:0.65),minutes-2);
  if(actual<low)return false;
  const extended=movie&&/(?:^|[\W_])(?:extended|longer|director[’' ._-]*s[ ._-]*cut|uncut|unrated|versione[ ._-]*integrale|edizione[ ._-]*estesa|ultimate[ ._-]*(?:cut|edition)|special[ ._-]*edition|restored[ ._-]*cut)(?:$|[\W_])/i.test(title);
  return actual<=Math.max(minutes+3,minutes*(extended?1.85:movie?1.35:1.55));
}

// Apply on every response, including a cached list newly enriched by the queue.
// Keep the original ranking and official links. Never substitute catalog time
// for a measurement, or alter the minutes consumed by the next playback app.
export function checkedStreams(streams,reference){
  const out=[];
  for(const s of streams){
    if(!s.infoHash){out.push(s);continue;}
    const hints=s.behaviorHints;
    const seconds=fileSeconds(hints?.deepSearchTracks?.durationSeconds)??fileSeconds(hints?.duration);
    if(!seconds){out.push(s);continue;}
    if(!fitsRuntime(reference,seconds,hints?.filename))continue;
    out.push({...s,behaviorHints:{...hints,duration:seconds}});
  }
  return out;
}
