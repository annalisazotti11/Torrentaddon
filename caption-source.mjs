import {parseCaptions} from './caption-codec.mjs';
import {readBytes} from './tracks.mjs';
import {isSupplement} from './runtime.mjs';

const service = 'https://opensubtitles-v3.strem.io/subtitles/';
const download = /^https:\/\/subs[1-9]\d?\.strem\.io\/en\/download\/subencoding-stremio-utf8\/src-api\/file\/([1-9]\d{0,14})$/;
const limit = 2 * 1024 * 1024;
const partial = /\b(?:forced|forzat[ioae]|foreign (?:parts?|dialogue) only|signs? (?:and |& )?songs?|(?:signs?|songs?|cartelli) only|solo (?:cartelli|scritte|canzoni)|(?:cartelli|scritte) (?:e|&) canzoni|commentar(?:y|ies)|comment[oi] (?:audio|del regista))\b/i;
const pack = /\b(?:season pack|stagione completa|complete season|(?:s|season |stagione )\d{1,3} (?:complete|completa|pack))\b/i;
const compilation = /\b(?:(?:episodi|episodes|puntate) \d+|multi episode|dietro le quinte)\b/i;
const pair = /\b(?:s(?:eason|tagione)?[ -]*(\d{1,3})[ -]*(?:e|ep|episode|episodio|puntata)[ -]*(\d{1,5})|(\d{1,3})x(\d{1,5}))(?=\b|[ex]\d)/gi;
const single = /\b(stagione|season|s(?=\d)|episode|episodio|ep|puntata|e(?=\d))[ -]*(\d{1,5})\b/gi;
const range = /^(?:[ex]\d| *(?:[-+&,/]|to |through |al |a |e |and ) *(?:(?:e|ep|episodio|episode|puntata) *)?\d{1,3}\b)/i;

async function bytes(url) {
  const control = new AbortController();
  const timer = setTimeout(()=>control.abort(), 6500);
  try {
    const res = await fetch(url, {redirect:'manual', signal:control.signal});
    if (res.status !== 200 || res.redirected) {
      await res.body?.cancel();
      throw new Error();
    }
    return await readBytes(res,limit);
  } finally { clearTimeout(timer); }
}

// Rank an exact episode above an unnumbered subtitle in the same archive.
// A contradictory name beats even the correct episode in the provider row.
function nameRank(value,{season,episode,id},releaseForExactFile=false) {
  if(typeof value!=='string'||value.length>1024)return false;
  const name=value.replace(/[._\s]+/g,' ').replace(/[–—]/g,'-');
  const words=name.replace(/[- ]+/g,' ').replace(/\b(?:non|not) (?:forced|forzat[ioae])\b/gi,'');
  if(partial.test(words)||compilation.test(words))return false;
  if(!episode){
    for(const [code] of words.matchAll(/\btt\d{7,10}\b/gi))if(code.toLowerCase()!==id)return false;
  }
  let rank=episode?1:2, first;
  const fileAt=name.lastIndexOf('/')+1;
  for(const code of name.matchAll(pair)){
    if(Number(code[1]??code[3])!==season||Number(code[2]??code[4])!==episode||!episode)return false;
    const tail=name.slice(code.index+code[0].length);
    if(range.test(tail))return false;
    first??=code.index;
    if(code.index>=fileAt)rank=2;
  }
  // A full season folder or release may contain a uniquely named SRT.
  // Never infer its episode from the folder when its own name is generic.
  if(!releaseForExactFile&&pack.test(words)){
    if(!episode||rank!==2||pack.test(name.slice(fileAt).replace(/[- ]+/g,' ')))return false;
  }
  // An isolated season/episode hint can contradict a record, never qualify one.
  for(const code of name.matchAll(single)){
    // Numbered film chapters may say "Episode 1" before their release year.
    if(!episode&&/^episod(?:e|io)$/i.test(code[1])&&/\b(?:19|20)\d{2}\b/.test(name.slice(code.index+code[0].length)))continue;
    const isSeason=/^s/i.test(code[1]);
    if(!episode||Number(code[2])!==(isSeason?season:episode))return false;
    if(!isSeason&&range.test(name.slice(code.index+code[0].length)))return false;
  }
  // Protect titles such as "Trailer Park ..." before the episode/year marker.
  const marker=first??name.search(/\b(?:19|20)\d{2}\b/);
  if(isSupplement(name.slice(Math.max(0,marker)))||/^[[(] *(?:sample|trailer|clip)\b/i.test(name))return false;
  return rank;
}

function matches(row,target) {
  const {season,episode,id}=target;
  if ([row.forced,row.isForced,row.is_forced,row.foreignPartsOnly,row.foreign_parts_only]
      .some(flag=>flag===true||flag===1||(typeof flag==='string'&&/^(?:1|true|yes)$/i.test(flag.trim())))) return false;
  if(!episode&&[row.imdb_id,row.imdbId].some(v=>typeof v==='string'&&/^tt\d{7,10}$/i.test(v)&&v.toLowerCase()!==id))return false;
  for (const [value,want] of [[row.season,season],[row.episode,episode]]) {
    if (value==null) continue;
    if (!Number.isSafeInteger(value) && !(typeof value==='string' && /^\d{1,5}$/.test(value))) return false;
    if (Number(value)!==want) return false;
  }
  let paired = false;
  for (const name of [row.subtitleFileName,row.fileName,row.filename]) {
    if (name==null) continue;
    const rank=nameRank(name,target);
    if(!rank)return false;
    if(rank===2)paired=true;
  }
  const exact=episode&&paired;
  for(const name of [row.movieReleaseName,row.label]){
    if(name==null)continue;
    const rank=nameRank(name,target,exact);
    if(!rank)return false;
    if(rank===2)paired=true;
  }
  return !episode || paired || (row.season!=null && row.episode!=null);
}

export function supportedCues(cues){
  return Array.isArray(cues)&&cues.length>=12&&cues.length<=3200&&cues.at(-1)?.end>=60000;
}

async function candidate(url,target) {
  const cues = parseCaptions(await bytes(url),path=>nameRank(path,target));
  // CC often covers more spoken lines. Noise descriptions alone must not win.
  let score = 0;
  for (const {text} of cues) {
    score += text.replace(/\[[^\[\]]*\]|\([^()]*\)/g,'').replace(/[^\p{L}\p{N}]/gu,'').length;
  }
  if (!score) throw new Error();
  return {score,cues};
}

/** Only the canonical media ID goes to the public provider. Never expose download URLs. */
export async function englishSource(type,id,acceptTimes) {
  const pattern = type==='movie' ? /^tt\d{7,10}$/ : type==='series'
    ? /^tt\d{7,10}:(0|[1-9]\d{0,2}):([1-9]\d{0,4})$/ : null;
  const target = typeof id==='string' && pattern?.exec(id);
  if (!target || /^tt0+(?=:|$)/.test(id)) throw new Error('Invalid subtitle target');
  const season = Number(target[1]??0), episode = Number(target[2]??0);
  const media={season,episode,id};
  try {
    const raw = await bytes(service+type+'/'+id+'.json');
    const {subtitles} = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if (!Array.isArray(subtitles) || subtitles.length>5000) throw new Error();
    const choices = new Map();
    let malformed = false;
    for (const row of subtitles) {
      if (!row || typeof row.lang!=='string' || !row.lang) { malformed=true; continue; }
      if (!['eng','ita','it'].includes(row.lang) || !matches(row,media)) continue;
      const file = typeof row.url==='string' && download.exec(row.url);
      if (!file) { malformed=true; continue; }
      if (row.lang!=='eng') return {state:'italian'};
      // The same file number may also be served by another CDN shard.
      if (choices.size<2) choices.set(file[1],row.url);
    }
    if (!choices.size) {
      if (malformed) throw new Error();
      return {state:'no-english'};
    }
    const results = await Promise.allSettled([...choices.values()].map(url=>candidate(url,media)));
    let best,unsupported,mismatch=false;
    for (const item of results) {
      if(item.status!=='fulfilled')continue;
      const {value}=item;
      if(!supportedCues(value.cues)){
        if(!unsupported||value.score>unsupported.score)unsupported=value;
      }else if(acceptTimes&&acceptTimes(value.cues)!==true){
        mismatch=true;
      }else if(!best||value.score>best.score)best=value;
    }
    if(!best&&mismatch)return {state:'timing-mismatch'};
    // Preserve the caller's unsupported state when neither file is translatable.
    best??=unsupported;
    if (!best) throw new Error();
    return {state:'available',cues:best.cues};
  } catch {
    // Neither external response bodies nor runtime fetch errors should escape.
    throw new Error('Subtitle source unavailable');
  }
}
