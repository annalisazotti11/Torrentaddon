import {parseCaptions} from './caption-codec.mjs';
import {readBytes} from './tracks.mjs';

const service = 'https://opensubtitles-v3.strem.io/subtitles/';
const download = /^https:\/\/subs[1-9]\d?\.strem\.io\/en\/download\/subencoding-stremio-utf8\/src-api\/file\/([1-9]\d{0,14})$/;
const limit = 2 * 1024 * 1024;
const partial = /(?:^|[\W_])(?:forced|forzat[ioae]|foreign[\W_]+(?:parts?|dialogue)[\W_]+only|signs?[\W_]+(?:and[\W_]+)?songs?|(?:signs?|songs?)[\W_]+only|solo[\W_]+cartelli)(?:$|[\W_])/i;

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

function matches(row,season,episode) {
  if ([row.forced,row.isForced,row.foreignPartsOnly,row.foreign_parts_only]
      .some(flag=>flag===true || flag===1 || flag==='1' || flag==='true')) return false;
  for (const [value,want] of [[row.season,season],[row.episode,episode]]) {
    if (value==null) continue;
    if (!Number.isSafeInteger(value) && !(typeof value==='string' && /^\d{1,5}$/.test(value))) return false;
    if (Number(value)!==want) return false;
  }
  // An episode can be catalogued under the right IMDb ID with the wrong file.
  let paired = false;
  for (const name of [row.subtitleFileName,row.movieReleaseName,row.label]) {
    if (name==null) continue;
    if (typeof name!=='string' || name.length>1024 || partial.test(name)) return false;
    const codes = /(?:^|[\W_])(?:s(?:eason)?[ ._-]*(\d{1,3})[ ._-]*e(?:p(?:isode)?)?[ ._-]*(\d{1,5})|(\d{1,3})x(\d{1,5}))(?!\d)/gi;
    for (const code of name.matchAll(codes)) {
      if (!episode || Number(code[1]??code[3])!==season || Number(code[2]??code[4])!==episode) return false;
      paired = true;
    }
    if (/s\d{1,3}e\d{1,5}(?:e\d+|[-+]e?\d{1,3}\b)/i.test(name)) return false;
  }
  return !episode || paired || (row.season!=null && row.episode!=null);
}

async function candidate(url) {
  const cues = parseCaptions(await bytes(url));
  // CC often covers more spoken lines. Noise descriptions alone must not win.
  let score = 0;
  for (const {text} of cues) {
    score += text.replace(/\[[^\[\]]*\]|\([^()]*\)/g,'').replace(/[^\p{L}\p{N}]/gu,'').length;
  }
  if (!score) throw new Error();
  return {score,cues};
}

/** Only the canonical media ID goes to the public provider. Never expose download URLs. */
export async function englishSource(type,id) {
  const pattern = type==='movie' ? /^tt\d{7,10}$/ : type==='series'
    ? /^tt\d{7,10}:(0|[1-9]\d{0,2}):([1-9]\d{0,4})$/ : null;
  const target = typeof id==='string' && pattern?.exec(id);
  if (!target || /^tt0+(?=:|$)/.test(id)) throw new Error('Invalid subtitle target');
  const season = Number(target[1]??0), episode = Number(target[2]??0);
  try {
    const raw = await bytes(service+type+'/'+id+'.json');
    const {subtitles} = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
    if (!Array.isArray(subtitles) || subtitles.length>5000) throw new Error();
    const choices = new Map();
    let malformed = false;
    for (const row of subtitles) {
      if (!row || typeof row.lang!=='string' || !row.lang) { malformed=true; continue; }
      if (!['eng','ita','it'].includes(row.lang) || !matches(row,season,episode)) continue;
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
    const results = await Promise.allSettled([...choices.values()].map(candidate));
    let best;
    for (const item of results) {
      if (item.status==='fulfilled' && (!best || item.value.score>best.score)) best=item.value;
    }
    if (!best) throw new Error();
    return {state:'available',cues:best.cues};
  } catch {
    // Neither external response bodies nor runtime fetch errors should escape.
    throw new Error('Subtitle source unavailable');
  }
}
