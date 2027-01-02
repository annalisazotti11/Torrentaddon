/** DeepSearch Personale — Stremio streams and subtitles addon for AIOStreams v2.
 * External indexers return torrent hashes; AIOStreams Service Wrapping manages TorBox.
 * Access only media you are entitled to download or stream.
 */
import {runtimeMinutes,fileSeconds,previewName,referenceFor,checkedStreams,fitsRuntime} from './runtime.mjs';
import {episodeRuntime} from './episode-runtime.mjs';
import {attachCaptions,processCaptions,serveSrt,subtitleRoute} from './captions.mjs';
import {searchCauldronIT,langTags,italianLookupTerms} from './italian.mjs';
import {indexedEpisodes} from './indexed-episodes.mjs';
import {localTitles} from './italian-titles.mjs';
import {discovery} from './discovery.mjs';
import {providerFetch} from './provider-http.mjs';
import {candidate,background,loadTracks,createJob,processJob} from './track-jobs.mjs';
import {beginInspection,tracksEnabled,trackLabels,episodeCodes} from './tracks.mjs';
export const manifest = Object.freeze({
  id: 'org.deepsearch.personale', version: '1.13.0',
  name: 'DeepSearch Personale',
  description: 'Ricerca unificata di film ed episodi per AIOStreams, con varianti italiane e inglesi e rimozione dei duplicati.',
  resources: ['stream','subtitles'], types: ['movie', 'series'], idPrefixes: ['tt'], catalogs: []
});

const json = (data, status=200, extra={}) => new Response(JSON.stringify(data), {
  status, headers: {'Content-Type':'application/json; charset=utf-8',
    'Access-Control-Allow-Origin':'*', 'Cache-Control':'public, max-age=180', ...extra}
});

const normal = str => String(str || '').normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
  .replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim().toLowerCase().replace(/\s+/g,' ');
const unique = list => [...new Set(list.filter(Boolean))];
const getYear = str => { const m=String(str||'').match(/(?:19\d{2}|20\d{2})/); return m ? +m[0] : null; };
const num = value => { const n=Number(value); return Number.isFinite(n) && n>=0 ? n : undefined; };

/** Encoded magnet hashes may use 40-digit hex or 32-digit base32. */
export function hashFrom(item) {
  const magnet = String(item.magnetUri || item.magnetUrl || item.magnet || item.magnet_url || item.magnet_link || item.link || '');
  const fromMagnet = magnet.match(/btih:([a-f0-9]{40}|[a-z2-7]{32})(?:[^a-z0-9]|$)/i)?.[1];
  let hash = String(item.infoHash || item.infohash || item.info_hash || item.hash || item.btih || fromMagnet || '').trim();
  if (/^[a-f\d]{40}$/i.test(hash) && !/^0{40}$/.test(hash)) return hash.toLowerCase();
  if (/^[A-Z2-7]{32}$/i.test(hash)) {
    let bits=0, count=0, bytes=[];
    for (const ch of hash.toUpperCase()) {
      bits=(bits<<5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch); count+=5;
      if(count>=8) { count-=8; bytes.push((bits >> count)&255); bits&=(1<<count)-1; }
    }
    return bytes.length===20 && bytes.some(Boolean) ? bytes.map(b=>b.toString(16).padStart(2,'0')).join('') : null;
  }
  return null;
}

const markers = /^(?:19\d{2}|20\d{2}|2160p|1080p|720p|480p|4k|uhd|hdr|hdr10|dv|dolby|bluray|blu|bdrip|brrip|remux|web|webdl|webrip|hdrip|dvdrip|hdtv|x264|x265|h264|h265|hevc|av1|proper|repack|extended|directors|unrated|internal|limited|ita|italian|eng|english|multi|dual|truehd|dts|atmos|aac|ac3|ddp|eac3|s\d{1,2}e\d{1,3}|s\d{1,2}|\d+x\d+)$/i;
const junk = /\b(?:camrip|telesync|tc|ts|xbet|password)\b/i;
const monthNames = ['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'];
const otherMonths = ['january','february','march','april','may','june','july','august','september','october','november','december'];

/** Exact date parser for broadcast TV release names (numerical or month names).
 * No loose year-only inference: a release is accepted by date only with matching day/month/year.
 */
const monthShort={gen:1,feb:2,mar:3,apr:4,mag:5,giu:6,lug:7,ago:8,set:9,sett:9,ott:10,nov:11,dic:12,
  jan:1,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,dec:12};
const dateISO=(y,m,d)=>{
  if(y<1900||y>2100||m<1||m>12||d<1||d>31) return null;
  const v=new Date(Date.UTC(y,m-1,d));
  return v.getUTCFullYear()===y && v.getUTCMonth()+1===m && v.getUTCDate()===d
    ? `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`:null;
};
const dateYear = token => {
  const y=Number(token);
  return /^\d{2}$/.test(token)?(y<70?2000+y:1900+y):y;
};
const dateMonth = token => {
  if(/^\d{1,2}$/.test(token))return Number(token);
  return monthNames.indexOf(token)+1 || otherMonths.indexOf(token)+1 || monthShort[token] || 0;
};
export function releaseDates(release){
  const source=String(release||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const dates=new Set();
  const add=(y,m,d)=>{const v=dateISO(y,m,d);if(v)dates.add(v);};
  // Dates with separators (dots, dashes, spaces, underscores) in European and ISO order.
  const t=normal(source).split(' ');
  for(let i=0;i<t.length-2;i++){
    const [a,b,c]=t.slice(i,i+3);
    if(/^\d{4}$/.test(a) && /^\d{1,2}$/.test(c)) add(+a,dateMonth(b),+c);
    if(/^\d{1,2}$/.test(a) && /^\d{2,4}$/.test(c)) add(dateYear(c),dateMonth(b),+a);
    if(/^[a-z]{3,}$/.test(a) && dateMonth(a) && /^\d{1,2}$/.test(b) && /^\d{2,4}$/.test(c)) add(dateYear(c),dateMonth(a),+b);
  }
  // Dates compactly encoded as YYYYMMDD or DDMMYYYY.
  const compact=source.match(/(?<!\d)(?:19\d{6}|20\d{6}|\d{8})(?!\d)/g)||[];
  for(const value of compact){
    add(Number(value.slice(0,4)),Number(value.slice(4,6)),Number(value.slice(6,8)));
    add(Number(value.slice(4,8)),Number(value.slice(2,4)),Number(value.slice(0,2)));
  }
  return [...dates];
}
export function matchesBroadcastDate(release,isoDate){
  return /^\d{4}-\d{2}-\d{2}$/.test(isoDate||'') && releaseDates(release).includes(isoDate);
}

function matchPrefix(release, alias, aliases=[]) {
  const stripped=String(release||'').replace(/^\s*(?:\[[^\]]{1,60}\]\s*){1,3}/, '');
  const releaseN=normal(stripped), name=normal(alias);
  if(!name || !releaseN.startsWith(name)) return null;
  let rest=releaseN.slice(name.length).trim();
  if(!rest) return '';
  const validStart = value => markers.test(value.split(' ')[0])
    || /^(?:italiano|itaeng|engita|(?:audio|dub|dubbed)ita|ita(?:audio|dub|dubbed)|multiaudio|multi\d{1,2}|s\d{1,2}(?:ep|episodio|episode)\d{1,3})\b/.test(value)
    || /^(?:\d{1,2}\s+\d{1,2}\s+20\d{2})\b/.test(value)
    // Italian broadcast releases frequently begin 'Puntata del ...' instead of SxxEyy.
    || /^(?:(?:la|il)\s+)?(?:puntata|episodio|episode)(?:\s+(?:del|dell|di|of))?\s+/i.test(value)
    || /^(?:\d{1,2}\s+(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|gen|feb|mar|apr|mag|giu|lug|ago|set|ott|nov|dic)\s+20\d{2})\b/.test(value)
    || /^(?:stagione|season)\s+\d{1,3}\s+(?:puntata|episodio|episode|ep)\s+\d{1,3}\b/.test(value)
    || /^\d{8}(?:\s|$)/.test(value)
    || /^\d{1,2}\s+\d{1,2}\s+(?:19|20)?\d{2}(?:\s|$)/.test(value);
  if(validStart(rest)) return rest;
  // Bilingual releases may prepend a second known alias.
  for(const alt of aliases) {
    const a=normal(alt);
    if(a && a!==name && rest.startsWith(a+' ')) {
      const tail=rest.slice(a.length).trim();
      if(validStart(tail)) return tail;
    }
  }
  return null;
}

/** Conservative matching: episode-number OR exact airdate required for series. */
export function verifyRelease(entry, target, requireYear=true) {
  const title=String(entry.title || entry.name || entry.filename || '').trim();
  const coded=title.replace(/_/g,' ');
  if (!title || junk.test(coded) || /https?:\/\/|magnet:\?|[\r\n]/i.test(title)) return null;
  if(target.type==='movie' && target.imdb && entry.movieId && entry.movieId!==target.imdb)return null;
  const aliases = [...target.aliases].sort((a,b)=>normal(b).length-normal(a).length);
  let rem=null;
  for (const alias of aliases) { rem=matchPrefix(title, alias, aliases); if(rem!==null) break; }
  if (rem===null || previewName(title,rem)) return null;
  if (target.type==='movie') {
    // Exclude episode codes outside the matched title, including bracket tags.
    const tags=coded.match(/^\s*(?:\[[^\]]{1,60}\]\s*){1,3}/)?.[0]||'';
    if(episodeCodes(tags+' '+rem,true).length)return null;
    const year=target.year;
    const releaseYear=(rem.match(/\b(?:19\d{2}|20\d{2})\b/) || [])[0];
    if (year && releaseYear && Number(releaseYear)!==year) return null;
    if (requireYear && year && !releaseYear) return null;
    if (/\b(?:complete|collection|trilogy|duology|pack)\b/i.test(coded)) return null;
  } else {
    const codes=episodeCodes(coded);
    // Distinguish remakes like Show.1995.S01E01 vs Show.2022.S01E01.
    // Ignore years in the title, suffixes after the episode and broadcast dates.
    const dated=rem.match(/^(19\d{2}|20\d{2}) (?:s\d{1,2}|\d{1,2}x|season |stagione )/);
    if(codes.length && dated && target.year && +dated[1]!==target.year &&
      dated[1]!==target.airedDate?.slice(0,4))return null;
    // Work on the suffix after the full alias. A language or codec tag can
    // precede the release year, while a year after SxxEyy can be the episode title.
    const suffixCode=episodeCodes(rem)[0];
    const leadingYear=rem.match(/^(19\d{2}|20\d{2})\b/)?.[1];
    if(codes.length && !suffixCode && leadingYear && target.year && +leadingYear<target.year)return null;
    if(suffixCode){
      const before=rem.slice(0,suffixCode.index).replace(/\b\d{3,4}\s*x\s*\d{3,4}\b/g,'');
      if(target.year && (before.match(/\b(?:19|20)\d{2}\b/g)||[]).some(y=>+y<target.year))return null;
      const tail=rem.slice(suffixCode.index+suffixCode[0].length).trim();
      // Italian episode ranges have the same ambiguity as "E01 to E03".
      // A repeated full episode label is fine if it agrees with the code.
      const range=tail.match(/^(?:a|al) (e(?:p(?:isodio)?)? ?|puntata )?(\d{1,3})(?: (.*))?$/);
      if(range && (range[1]||/^0\d/.test(range[2])||!range[3]||markers.test(range[3].split(' ')[0])))return null;
      const repeated=tail.match(/^(?:puntata|episodio|episode) *(\d{1,3})(?: |$)/);
      if(repeated && +repeated[1]!==+suffixCode[2])return null;
    }
    if(codes.length>1 || /\bS\d{1,2}[ .-]*(?:E|EP|EPISODE|EPISODIO)\d{1,3}E\d/i.test(coded))return null;
    if(codes.some(m=>/^[ .]*(?:(?:to|through|-|&|\+)[ .-]*(?:e|ep)?|ep?)[ .-]*\d{1,3}\b/i.test(coded.slice(m.index+m[0].length))))return null;
    const matches = codes.map(m => [+m[1],+m[2]]);
    const matchEpisode = matches.length===1 && matches[0][0]===target.season && matches[0][1]===target.episode;
    const hasAirDate = !target.sharedAirDate && matchesBroadcastDate(rem, target.airedDate);
    if(!matchEpisode && !hasAirDate) return null;
    // TVDB/TMDB/Cinemeta can number a broadcast differently. The exact verified
    // broadcast date may override a DIFFERENT season/episode, never a mismatched date.
    if(matches.length && !matchEpisode && (target.imdb!=='tt0887984' || matches[0][0]===target.season))return null;
    // An explicit incorrect date is suspicious even if SxxEyy matched.
    const statedDates=releaseDates(rem);
    if(target.airedDate && statedDates.length && !statedDates.includes(target.airedDate)) return null;
    if (/\b(?:complete|season[ .-]*pack)\b/i.test(coded)) return null;
  }
  return {title, remainder:rem};
}

const quality = title => /(?:2160p|4k|uhd)/i.test(title) ? '2160p' : /1080p/i.test(title) ? '1080p' : /720p/i.test(title) ? '720p' : 'unknown';
function rank(item) {
  const t=item.title; let score = /remux/i.test(t)?65:/bluray|blu-ray/i.test(t)?45:/web.?dl/i.test(t)?30:0;
  score+=quality(t)==='2160p'?30:quality(t)==='1080p'?19:quality(t)==='720p'?8:0;
  score+=(/\b(?:hdr|dv|dolby.vision|hdr10)\b/i.test(t)?6:0);
  score+=Math.min(Math.log2((item.seeders||0)+1),10);
  return score;
}
function fromResult(item, source) {
  if (!item || typeof item !== 'object') return null;
  const title=String(item.title || item.name || item.filename || '');
  const hash=hashFrom(item);
  if(!hash || !title) return null;
  const seeders=num(item.liveSeeders ?? item.seeders ?? item.seeds ?? item.seed) || 0;
  const size=num(item.bytes ?? item.size_bytes ?? item.size ?? item.filesize ?? item.file_size);
  const published=item.createdAt || item.date || item.published || item.publishDate || item.timestamp || item.date_released_unix;
  const rawIndex=item.fileIdx ?? item.file_idx;
  const fileIdx=typeof rawIndex==='number'||typeof rawIndex==='string'&&/^\d+$/.test(rawIndex)
    ? Number(rawIndex):undefined;
  if(fileIdx!==undefined&&(!Number.isSafeInteger(fileIdx)||fileIdx<0))return null;
  const movieId=String(item.imdb_id??item.imdbId??item.imdb_code??'').trim();
  const duration=fileSeconds(item.durationSeconds)??fileSeconds(item.duration_seconds)??fileSeconds(item.behaviorHints?.duration);
  return {title, hash, seeders, size, published, fileIdx, source,
    ...(/^tt\d{6,12}$/.test(movieId)?{movieId}:{}),...(duration?{durationSeconds:duration}:{})};
}
function unpack(raw) {
  const first = raw?.hits?.hits || raw?.results || raw?.torrents || raw?.data?.results || raw?.data || raw?.hits || raw?.items || raw?.documents || raw;
  if(!Array.isArray(first)) return [];
  // Some indexes return a flat row with the tracker name in "source".
  // Only unwrap nested result objects, never replace the row with that name.
  return first.map(x=>x?._source && typeof x._source==='object' ? x._source :
    x?.source && typeof x.source==='object' && !x.title && !x.name ? x.source : x).filter(Boolean);
}
async function getJSON(url, opts={}) {
  const ctrl=new AbortController();
  const {timeoutMs, ...fetchOptions}=opts;
  const timer=setTimeout(()=>ctrl.abort(), Math.max(1000,Math.min(11000,Number(timeoutMs||4500))));
  try {
    const signal=opts.signal?AbortSignal.any([ctrl.signal,opts.signal]):ctrl.signal;
    const res=await providerFetch(url, {...fetchOptions, signal, headers:{'Accept':'application/json',...(fetchOptions.headers||{})}});
    return await res.json();
  } finally { clearTimeout(timer); }
}

function safeQuery(q) { return q.length>110 ? q.slice(0,110) : q; }
// Inspect only explicit per-file indices. A rejected or ambiguous table does
// not change the usual single-release path or inherit a folder's audio.
function withIndexedEpisodes(row,raw,target) {
  if(!row)return [];
  const found=indexedEpisodes(row,raw?.files,target,verifyRelease);
  return found.length?found:[row];
}
async function searchKnaben(q,target) {
  const u=new URL('https://api.knaben.org/v2/search');
  u.searchParams.set('q',safeQuery(q)); u.searchParams.set('s','60'); u.searchParams.set('o','seeders');
  const data=await getJSON(u.toString());
  return unpack(data).flatMap((x,i)=>withIndexedEpisodes(fromResult(x,'Knaben'),i<160?x:null,target));
}
async function searchBitsearch(q, target, env) {
  const u=new URL('https://bitsearch.eu/api/v1/search');
  u.searchParams.set('q',safeQuery(q)); u.searchParams.set('limit','60');
  u.searchParams.set('category',target.type==='series'?'3':'2');
  const headers={}; if(env.BITSEARCH_API_KEY) headers['x-api-key']=env.BITSEARCH_API_KEY;
  const data=await getJSON(u.toString(),{headers});
  return unpack(data).flatMap((x,i)=>withIndexedEpisodes(fromResult(x,'Bitsearch'),i<160?x:null,target));
}

/** Additional provider adapters: each one uses an independently documented API. */
async function searchEZTV(target) {
  if (target.type!=='series') return [];
  const u=new URL('https://eztv.yt/api/get-torrents');
  u.searchParams.set('imdb_id',target.imdb.replace(/^tt/,''));
  u.searchParams.set('limit','100');
  const data=await getJSON(u.toString());
  return (Array.isArray(data.torrents)?data.torrents:[]).map(x=>fromResult({
    ...x, title:x.filename || x.title, magnetUrl:x.magnet_url, seeders:x.seeds,
    size_bytes:x.size_bytes, published:x.date_released_unix
  },'EZTV')).filter(Boolean);
}
async function searchYTS(target) {
  if (target.type!=='movie') return [];
  const u=new URL('https://movies-api.accel.li/api/v2/list_movies.json');
  u.searchParams.set('query_term',target.imdb); u.searchParams.set('limit','20');
  const data=await getJSON(u.toString());
  const movies=Array.isArray(data?.data?.movies)?data.data.movies:[];
  return movies.filter(m=>m.imdb_code===target.imdb && (!target.year || +m.year===target.year))
    .flatMap(m=>(m.torrents||[]).map(t=>fromResult({
      title:`${m.title || m.title_english}.${m.year}.${t.quality || ''}.${t.type || 'WEB'}`,
      hash:t.hash,seeders:t.seeds,size_bytes:t.size_bytes,published:t.date_uploaded_unix
    },'YTS'))).filter(Boolean);
}
async function searchRarbg(target) {
  const u=new URL(`https://therarbg.com/api/v1/title/${target.imdb}/`);
  if(target.type==='series'){
    u.searchParams.set('season',String(target.season));
    u.searchParams.set('episode',String(target.episode));
  }
  const data=await getJSON(u.toString());
  const results=Array.isArray(data.torrents)?data.torrents:[];
  return results.map(x=>fromResult({...x,title:x.name || x.title,published:x.added},'TheRarBg')).filter(Boolean);
}

/** Lightweight, dependency-free Torznab RSS parser. Only output entries with verifiable SHA-1 infohash. */
function entityDecode(v){
  return String(v||'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(m,k)=>{
    const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
    if(k[0]==='#'){const n=k[1]?.toLowerCase()==='x'?parseInt(k.slice(2),16):parseInt(k.slice(1),10);
      return Number.isInteger(n)&&n>0&&n<=0x10ffff?String.fromCodePoint(n):m;}
    return entities[k.toLowerCase()]||m;
  }).trim();
}
function xmlTag(block,name){
  const re=new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`,'i');
  return entityDecode(block.match(re)?.[1]);
}
function xmlAttr(block,name){
  for(const hit of block.matchAll(/<(?:[\w-]+:)?attr\b([^>]*?)\/?>/gi)){
    const attrs=hit[1];
    const k=attrs.match(/\bname\s*=\s*(["'])(.*?)\1/i)?.[2];
    if(k?.toLowerCase()===name.toLowerCase()) return entityDecode(attrs.match(/\bvalue\s*=\s*(["'])(.*?)\1/i)?.[2]);
  }
  return '';
}
export function parseTorznab(xml,source='Torznab'){
  const entries=[];
  for(const match of String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)){
    const body=match[1];
    const title=xmlTag(body,'title');
    const magnet=xmlAttr(body,'magneturl') || xmlTag(body,'link');
    const hash=xmlAttr(body,'infohash') || xmlAttr(body,'hash');
    const entry=fromResult({title,hash,magnetUrl:magnet,seeders:xmlAttr(body,'seeders') || xmlAttr(body,'seed'),
      size_bytes:xmlTag(body,'size') || xmlAttr(body,'size'),published:xmlTag(body,'pubDate')},source);
    if(entry)entries.push(entry);
  }
  return entries;
}
async function getXML(url,headers={}){
  const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),4500);
  try {const response=await providerFetch(url,{signal:ctrl.signal,headers:{'Accept':'application/xml, application/rss+xml, text/xml',...headers}});
    const xml=await response.text(); if(xml.length>2_000_000) throw Error('RSS too large'); return xml;
  }finally{clearTimeout(timer);}
}
async function searchTorlock(target){
  const u=new URL('https://www.torlock.com/torznab/api');
  u.searchParams.set('t',target.type==='movie'?'movie':'tvsearch');
  u.searchParams.set('q',target.aliases[0]);
  if(target.type==='series') {u.searchParams.set('season',String(target.season));u.searchParams.set('ep',String(target.episode));}
  u.searchParams.set('limit','50');
  return parseTorznab(await getXML(u.toString()),'Torlock');
}
/** Optional standard Torznab feed configured via secret TORZNAB_FEEDS (JSON array). */
function feedsFromEnv(env){
  if(!env.TORZNAB_FEEDS)return [];
  try {
    const list=JSON.parse(env.TORZNAB_FEEDS);
    if(!Array.isArray(list))return [];
    return list.slice(0,50).filter(x=>typeof x?.url==='string' && /^https:\/\//i.test(x.url)
      && !/\b(?:localhost|127\.|0\.0\.0|\[::1\])\b/i.test(x.url));
  }catch{return [];}
}
async function searchCustomTorznab(target,feed){
  const u=new URL(feed.url);
  u.searchParams.set('t',target.type==='movie'?'movie':'tvsearch');
  const parts=target.airedDate?.split('-')||[];
  const isBroadcast=feed.queryMode==='date' && target.type==='series' && parts.length===3;
  u.searchParams.set('q',isBroadcast?`${target.aliases[0]} ${parts[2]}.${parts[1]}.${parts[0]}`:target.aliases[0]);
  if(isBroadcast)u.searchParams.set('t','search');
  if(feed.apikey)u.searchParams.set('apikey',String(feed.apikey));
  if(target.type==='series'){u.searchParams.set('season',String(target.season));u.searchParams.set('ep',String(target.episode));}
  u.searchParams.set('limit','80');
  return parseTorznab(await getXML(u.toString()),'Torznab: '+String(feed.name||new URL(feed.url).hostname).slice(0,50));
}

/** Extra public search indexes. They return hashes only; TorBox processing remains in AIOStreams.
 * Individual providers can fail or throttle without hiding other providers' results.
 */
async function searchAPIBay(q) {
  const u=new URL('https://apibay.org/q.php');
  u.searchParams.set('q',safeQuery(q));
  u.searchParams.set('cat','0');
  const data=await getJSON(u.toString());
  if(!Array.isArray(data)) return [];
  return data.filter(x=>x && x.id!=='0').map(x=>fromResult({
    title:x.name,info_hash:x.info_hash,seeders:x.seeders,
    size_bytes:x.size,published:x.added
  },'APIBay')).filter(Boolean);
}

async function searchTorrentsCSV(q) {
  const u=new URL('https://torrents-csv.com/service/search');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('size','60');
  const data=await getJSON(u.toString());
  const rows=Array.isArray(data?.torrents)?data.torrents:[];
  return rows.map(x=>fromResult({
    title:x.name,infohash:x.infohash,seeders:x.seeders,
    size_bytes:x.size_bytes,published:x.scraped_date || x.created_unix
  },'Torrents-CSV')).filter(Boolean);
}

async function searchTorrentProject(q) {
  const u=new URL('https://torrentproject.se/');
  u.searchParams.set('s',safeQuery(q));u.searchParams.set('out','json');
  u.searchParams.set('num','50');u.searchParams.set('filter','2000');
  const data=await getJSON(u.toString());
  // Older public API deployments have used both arrays and hash-keyed objects.
  const rows=Array.isArray(data)?data:Array.isArray(data?.torrents)?data.torrents:
    Array.isArray(data?.results)?data.results:
    data && typeof data==='object'?Object.entries(data).filter(([,v])=>v && typeof v==='object')
      .map(([hash,v])=>({...v,hash:v.hash||hash})):[];
  return rows.map(x=>fromResult({
    title:x.title || x.name,hash:x.hash || x.infohash || x.info_hash,
    seeders:x.seeds ?? x.seeders,size_bytes:x.size_bytes ?? x.size,
    published:x.date || x.created
  },'TorrentProject')).filter(Boolean);
}

function parseHumanSize(value) {
  if(typeof value==='number') return value;
  const m=String(value||'').match(/([\d.,]+)\s*(TiB|GiB|MiB|KiB|TB|GB|MB|KB|B)\b/i);
  if(!m) return undefined;
  const n=Number(m[1].replace(',','.'));if(!Number.isFinite(n))return undefined;
  const units={b:1,kb:1e3,mb:1e6,gb:1e9,tb:1e12,kib:1024,mib:1024**2,gib:1024**3,tib:1024**4};
  return Math.round(n*units[m[2].toLowerCase()]);
}
async function searchNyaa(q) {
  const u=new URL('https://nyaa.si/');
  u.searchParams.set('page','rss');u.searchParams.set('c','1_0');
  u.searchParams.set('q',safeQuery(q));
  const xml=await getXML(u.toString());
  const rows=[];
  for(const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const body=match[1];
    const entry=fromResult({
      title:xmlTag(body,'title'),hash:xmlTag(body,'nyaa:infoHash'),
      seeders:xmlTag(body,'nyaa:seeders'),
      size_bytes:parseHumanSize(xmlTag(body,'nyaa:size')),
      published:xmlTag(body,'pubDate')
    },'Nyaa');
    if(entry)rows.push(entry);
  }
  return rows;
}


/** Stable JSON index with ready-to-use BTIH hashes (documented at magnetz.eu/apis). */
async function searchMagnetz(q) {
  const u=new URL('https://magnetz.eu/api/magnets/search');
  u.searchParams.set('query',safeQuery(q));u.searchParams.set('page','1');
  const response=await getJSON(u.toString());
  const rows=Array.isArray(response?.data)?response.data:[];
  return rows.map(x=>fromResult({
    title:x.name,info_hash:x.info_hash,magnet_link:x.magnet_link,
    seeders:x.seeders,size_bytes:x.size,createdAt:x.created_at
  },'Magnetz')).filter(Boolean);
}

/** Minimal HTML-only parser for UIndex listing/search pages, no browser emulation.
 * The UIndex search URL is often challenge-protected. The category listing is
 * a best-effort fallback; results without a magnet or valid hash are discarded.
 */
function cleanHTML(v) {return entityDecode(String(v||'').replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ')).replace(/\s+/g,' ').trim();}
function attrValue(tag,key){
  const m=String(tag||'').match(new RegExp('\\b'+key+'\\s*=\\s*(["\\\'])(.*?)\\1','i'));
  return m?entityDecode(m[2]):'';
}
export function parseUIndexHTML(html){
  const table=String(html||'').match(/<table\b[^>]*class\s*=\s*["'][^"']*\bsr-table\b[^"']*["'][^>]*>([\s\S]*?)<\/table>/i)?.[1];
  if(!table) return [];
  const output=[];
  for(const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const cells=[...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map(m=>m[1]);
    if(cells.length<5)continue;
    const anchors=[...cells[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
      .map(m=>({href:attrValue('<a '+m[1]+'>','href'),label:cleanHTML(m[2])}));
    const magnet=anchors.find(a=>a.href.startsWith('magnet:'))?.href;
    const title=anchors.find(a=>a.href.startsWith('/') && a.label)?.label || cleanHTML(cells[1]);
    const entry=fromResult({title,magnetUrl:magnet,
      size_bytes:parseHumanSize(cleanHTML(cells[2])),
      seeders:Number(cleanHTML(cells[3]).replace(/[^0-9]/g,''))||0},'UIndex');
    if(entry)output.push(entry);
  }
  return output;
}
async function getHTML(url){
  const ctrl=new AbortController(); const timer=setTimeout(()=>ctrl.abort(),4500);
  try{
    const res=await providerFetch(url,{signal:ctrl.signal,headers:{'Accept':'text/html'}});
    const body=await res.text();if(body.length>1_500_000)throw Error('HTML too large');
    if(/cf-chl|challenge-platform|just a moment\s*<\/title>|captcha verification/i.test(body))
      throw Error('Browser verification required: inaccessible from Cloudflare Worker');
    return body;
  }finally{clearTimeout(timer);}
}
async function searchUIndex(target){
  const u=new URL('https://uindex.org/search.php');
  u.searchParams.set('c',target.type==='movie'?'1':'2');
  u.searchParams.set('search',target.aliases[0]);
  try{
    const html=await getHTML(u.toString());
    const parsed=parseUIndexHTML(html);
    if(parsed.length) return parsed;
    // When the request is blocked or returns no recognized listing, diagnose
    // rather than silently claiming a working source with zero results.
    if(!/sr-table/.test(html))throw Error('UIndex table unavailable (possible challenge)');
    return [];
  }catch(error){
    // UIndex has no stable search API. Try only a public category listing.
    const listing=new URL('https://uindex.org/search.php');
    listing.searchParams.set('c',target.type==='movie'?'1':'2');
    try{
      const rows=parseUIndexHTML(await getHTML(listing.toString()));
      if(rows.length)return rows.filter(x=>target.aliases.some(a=>normal(x.title).includes(normal(a))));
    }catch{}
    throw error;
  }
}

/** BT4G XML RSS as used by SearXNG; returns torrent identifiers only when
 * the feed itself includes a BTIH magnet/hash. Never infer a hash from an ID.
 */
export function parseBT4GRSS(xml){
  const rows=[];
  for(const m of String(xml||'').matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)){
    const body=m[1];
    const enclosures=[...body.matchAll(/<enclosure\b[^>]*>/gi)].map(x=>attrValue(x[0],'url'));
    const explicitMagnet=body.match(/magnet:\?xt=urn:btih:[a-z0-9]{32,40}(?:[^\s"'<>]*)/i)?.[0];
    const all=[xmlTag(body,'link'),xmlTag(body,'guid'),xmlTag(body,'torrent:magnetURI'),
      xmlTag(body,'magnetURI'),...enclosures,entityDecode(explicitMagnet)].filter(Boolean);
    const magnet=all.find(s=>/btih:/i.test(s))||'';
    const hash=xmlTag(body,'torrent:infoHash')||xmlTag(body,'infoHash')||
      (all.find(s=>/\b[a-f0-9]{40}\b/i.test(s))||'').match(/\b[a-f0-9]{40}\b/i)?.[0];
    const item=fromResult({title:xmlTag(body,'title'),magnetUrl:magnet,hash,
      seeders:xmlTag(body,'torrent:seeders')||xmlTag(body,'seeders'),
      size_bytes:parseHumanSize(xmlTag(body,'size')||xmlTag(body,'description')),
      published:xmlTag(body,'pubDate')},'BT4G RSS');
    if(item)rows.push(item);
  }
  return rows;
}
async function searchBT4G(q,target){
  const u=new URL('https://bt4gprx.com/search');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('orderby','seeders');
  u.searchParams.set('category',target.type==='movie'?'movie':'all');
  u.searchParams.set('p','1');u.searchParams.set('page','rss');
  return parseBT4GRSS(await getXML(u.toString()));
}

/** DHT-only discovery: BTDig searches magnet metadata rather than one tracker.
 * Adapted from the public-domain qBittorrent BTDig plugin (galaris).
 */
export function parseBTDigHTML(html){
  const found=[];
  const blocks=String(html||'').split(/(?=<div\b[^>]*class\s*=\s*["'][^"']*\bone_result\b)/i).slice(1);
  for(const block of blocks.slice(0,60)){
    const nameArea=block.match(/<div\b[^>]*class\s*=\s*["'][^"']*\btorrent_name\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]||'';
    const title=cleanHTML(nameArea.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i)?.[1]||nameArea);
    const links=[...block.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1/gi)].map(x=>entityDecode(x[2]));
    const magnet=links.find(x=>/^magnet:\?xt=urn:btih:/i.test(x))||'';
    const size=cleanHTML(block.match(/<span\b[^>]*class\s*=\s*["'][^"']*\btorrent_size\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1]);
    const torrent=fromResult({title,magnetUrl:magnet,size_bytes:parseHumanSize(size)},'BTDig');
    if(torrent)found.push(torrent);
  }
  return found;
}
async function searchBTDig(q){
  const u=new URL('https://www.btdig.com/search');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('order','0');
  const html=await getHTML(u.toString());
  const rows=parseBTDigHTML(html);
  if(!rows.length && /one_result/.test(html))throw Error('BTDig parsing failed (changed listing)');
  return rows;
}

/** SolidTorrents public result pages contain magnet hrefs inside result cards.
 * Accept the pre-2026 list layout and a heading-based fallback; never invent hashes.
 */
export function parseSolidTorrentsHTML(html){
  const found=[];
  const content=String(html||'');
  const blocks=[...content.matchAll(/<li\b[^>]*class\s*=\s*["'][^"']*\bsearch-result\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)].map(x=>x[1]);
  for(const b of blocks.slice(0,60)){
    const label=cleanHTML(b.match(/<h[345]\b[^>]*>([\s\S]*?)<\/h[345]>/i)?.[1]||'');
    const matches=[...b.matchAll(/<a\b[^>]*href\s*=\s*(["'])(.*?)\1/gi)].map(x=>entityDecode(x[2]));
    const magnet=matches.find(x=>/^magnet:\?xt=urn:btih:/i.test(x))||'';
    const sizeText=cleanHTML(b.match(/<div\b[^>]*class\s*=\s*["'][^"']*\bstats\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1]||'');
    const torrent=fromResult({title:label,magnetUrl:magnet,size_bytes:parseHumanSize(sizeText)},'SolidTorrents');
    if(torrent)found.push(torrent);
  }
  // Older public layouts use h3 titles and magnet anchors in adjacent cards.
  if(!found.length){
    for(const m of content.matchAll(/<h3\b[^>]*class\s*=\s*["'][^"']*subtitle-2[^"']*["'][^>]*>([\s\S]*?)<\/h3>/gi)){
      const near=content.slice(m.index,Math.min(content.length,m.index+2500));
      const magnet=entityDecode(near.match(/<a\b[^>]*href\s*=\s*(["'])(magnet:\?xt=urn:btih:[^"']+)\1/i)?.[2]);
      const item=fromResult({title:cleanHTML(m[1]),magnetUrl:magnet},'SolidTorrents');
      if(item)found.push(item);
    }
  }
  return found;
}
async function searchSolidTorrents(q){
  const u=new URL('https://solidtorrents.eu/search');
  u.searchParams.set('q',safeQuery(q));
  const html=await getHTML(u.toString());
  const entries=parseSolidTorrentsHTML(html);
  if(!entries.length && /search-result|subtitle-2/.test(html))throw Error('SolidTorrents parsing failed (changed listing)');
  return entries;
}

/** BitSearch webpage fallback. Different host than the API, independently rate limited.
 * Its result listing has a magnet action and a linked release title.
 */
export function parseBitSearchHTML(html){
  const content=String(html||'');
  const entries=[];
  const blocks=content.split(/(?=<div\b[^>]*class\s*=\s*["'][^"']*\bbg-white\b)/i).slice(1);
  for(const block of blocks.slice(0,70)){
    const anchors=[...block.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
      .map(a=>({href:attrValue('<a '+a[1]+'>','href'),title:cleanHTML(a[2])}));
    const magnet=anchors.find(a=>/^magnet:\?xt=urn:btih:/i.test(a.href))?.href||'';
    const title=anchors.find(a=>/\/(?:torrent|torrents)\//i.test(a.href) && a.title.length>=3)?.title ||
      anchors.find(a=>a.href && !a.href.startsWith('magnet:') && a.title.length>10)?.title||'';
    const item=fromResult({title,magnetUrl:magnet},'BitSearch Web');
    if(item)entries.push(item);
  }
  return entries;
}
async function searchBitsearchWeb(q){
  const u=new URL('https://bitsearch.to/search');u.searchParams.set('q',safeQuery(q));
  return parseBitSearchHTML(await getHTML(u.toString()));
}

/** BitTorrented: independent public JSON catalogue, no login.
 * Documented response shape: results[{torrent_infohash,torrent_name,torrent_total_size,torrent_seeders}].
 */
export function parseBitTorrentedJSON(payload){
  const rows=Array.isArray(payload?.results)?payload.results:
    Array.isArray(payload?.data?.results)?payload.data.results:[];
  return rows.slice(0,80).map(x=>fromResult({
    title:x.torrent_name,info_hash:x.torrent_infohash,
    size_bytes:x.torrent_total_size,seeders:x.torrent_seeders,
    createdAt:x.torrent_created_at
  },'BitTorrented')).filter(Boolean);
}
async function searchBitTorrented(q,target){
  const u=new URL('https://bittorrented.com/api/search/torrents');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('type','video');
  u.searchParams.set('limit','50');u.searchParams.set('sortBy','seeders');
  u.searchParams.set('sortOrder','desc');
  return parseBitTorrentedJSON(await getJSON(u.toString()));
}

/** TorBox Search indexes torrent metadata from Orion and others; requires paid-plan
 * eligibility and an API key. Never expose bearer tokens in diagnostic logs or URLs.
 * Does NOT add torrents to a TorBox account; read-only search requests only.
 */
export function parseTorBoxSearchJSON(payload,target){
  const data=payload?.data;
  const rows=Array.isArray(data?.torrents)?data.torrents:Array.isArray(data)?data:[];
  return rows.slice(0,160).flatMap(x=>withIndexedEpisodes(fromResult({
    title:x.raw_title||x.name||x.title,
    fileIdx:x.fileIdx??x.file_idx,
    hash:x.hash||x.info_hash||x.infoHash,
    magnet:x.magnet,
    size_bytes:x.size,seeders:x.last_known_seeders??x.seeders,
    imdb_id:x.imdb_id??x.imdbId,durationSeconds:x.duration_seconds??x.durationSeconds,
    published:x.created_at||x.added
  },'TorBox Search'),x,target));
}
async function searchTorBoxByID(target,env){
  const key=String(env.TORBOX_SEARCH_API_KEY||'').trim();
  if(!key)return [];
  const u=new URL(`https://search-api.torbox.app/torrents/imdb:${target.imdb}`);
  u.searchParams.set('metadata','true');u.searchParams.set('check_cache','false');
  u.searchParams.set('check_owned','false');
  if(target.type==='series'){
    u.searchParams.set('season',String(target.season));
    u.searchParams.set('episode',String(target.episode));
  }
  return parseTorBoxSearchJSON(await getJSON(u.toString(),{headers:{Authorization:`Bearer ${key}`},timeoutMs:8500}),target);
}
async function searchTorBoxByQuery(q,env){
  const key=String(env.TORBOX_SEARCH_API_KEY||'').trim();
  if(!key)return [];
  const u=new URL(`https://search-api.torbox.app/torrents/search/${encodeURIComponent(safeQuery(q))}`);
  u.searchParams.set('metadata','true');u.searchParams.set('check_cache','false');
  u.searchParams.set('check_owned','false');
  return parseTorBoxSearchJSON(await getJSON(u.toString(),{headers:{Authorization:`Bearer ${key}`},timeoutMs:8500}),target);
}

/** TSP public multiple-index aggregator, optionally enabled with its free API key.
 * Each result must include a real 40-character infohash or a parseable magnet.
 */
export function parseTSPJSON(payload,target){
  const rows=Array.isArray(payload?.torrents)?payload.torrents:[];
  return rows.slice(0,160).flatMap(x=>withIndexedEpisodes(fromResult({
    title:x.name||x.title,hash:x.infoHash||x.info_hash||x.hash,
    fileIdx:x.fileIdx??x.file_idx,
    magnet:x.magnet||x.magnet_uri,seeders:x.seeders??x.seeds,
    size_bytes:x.size_bytes||x.sizeBytes||x.size,
    imdb_id:x.imdb_id??x.imdbId,durationSeconds:x.duration_seconds??x.durationSeconds,
    published:x.published||x.date
  },'TSP Multi-Indexer'),x,target));
}
async function searchTSP(q,env,target){
  const key=String(env.TSP_API_KEY||'').trim();
  if(!key)return [];
  const u=new URL('https://api.tspsearch.dev/api/v1/search');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('limit','70');
  return parseTSPJSON(await getJSON(u.toString(),{headers:{'X-Api-Key':key},timeoutMs:8000}),target);
}

/** The RarBg documented free text-search API, unlike the IMDb title API which
 * may legitimately 404 for long-running or non-English television programmes.
 */
export function parseRarbgSearchJSON(payload){
  const rows=Array.isArray(payload?.results)?payload.results:
    Array.isArray(payload?.torrents)?payload.torrents:[];
  return rows.slice(0,80).map(x=>fromResult({
    ...x,title:x.name||x.title||x.release_name,
    hash:x.info_hash||x.infoHash||x.hash,
    magnet:x.magnet||x.magnet_link,seeders:x.seeders,
    size_bytes:x.size_bytes||x.size,published:x.added||x.created_at
  },'TheRarBg Search')).filter(Boolean);
}
async function searchRarbgText(q){
  const u=new URL('https://therarbg.com/api/v1/search/');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('limit','50');
  return parseRarbgSearchJSON(await getJSON(u.toString()));
}


/** 1.0.0: optional public indexes. Experimental HTML mirrors may return 403/429.
 * No cookies, captchas, browser bypass, scripts or guessed torrent hashes.
 */
const publicSourceStatus=Object.freeze([
  ['Cauldron IT','ENABLE_CAULDRON_IT','json'],
  ['Knaben','ENABLE_KNABEN','json'],['EZTV','ENABLE_EZTV','json'],
  ['YTS','ENABLE_YTS','json'],['TheRarBg','ENABLE_RARBG','json'],
  ['Torlock','ENABLE_TORLOCK','torznab'],['BitSearch API','ENABLE_BITSEARCH','json'],
  ['APIBay / The Pirate Bay','ENABLE_APIBAY','json'],['Torrents-CSV','ENABLE_TORRENTSCSV','json'],
  ['TorrentProject','ENABLE_TORRENTPROJECT','json'],['Nyaa','ENABLE_NYAA','rss'],
  ['UIndex','ENABLE_UINDEX','html'],['Magnetz','ENABLE_MAGNETZ','json'],
  ['BT4G','ENABLE_BT4G','rss'],['BTDig','ENABLE_BTDIG','html'],
  ['SolidTorrents','ENABLE_SOLIDTORRENTS','html'],['BitSearch Web','ENABLE_BITSEARCH_WEB','html'],
  ['BitTorrented','ENABLE_BITTORRENTED','json'],['TheRarBg Search','ENABLE_RARBG_SEARCH','json'],
  ['TorBox Search','ENABLE_TORBOX_SEARCH','key'],['TSP Search','ENABLE_TSP_SEARCH','key'],
  ['1337x','ENABLE_1337X','html'],['LimeTorrents','ENABLE_LIMETORRENTS','html'],
  ['TorrentDownloads','ENABLE_TORRENTDOWNLOADS','json'],['SubsPlease','ENABLE_SUBSPLEASE','json'],
  ['TorrentProject RSS','ENABLE_TORRENTPROJECT_RSS','rss'],['EZTV alternate','ENABLE_EZTV_ALTERNATE','json'],
  ['YTS official','ENABLE_YTS_OFFICIAL','json']
]);
const offByDefault=new Set(['TheRarBg','BitSearch API','TorrentProject','Nyaa','UIndex','Magnetz',
  '1337x','TorrentProject RSS','SubsPlease','TorrentDownloads','EZTV alternate','YTS official']);
export function sourceCatalog(env={}){
  const list=publicSourceStatus.map(([name,flag,kind])=>({name,kind,
    configured: kind!=='key' || Boolean(name==='TorBox Search'?env.TORBOX_SEARCH_API_KEY:env.TSP_API_KEY),
    enabled:env[flag]===undefined?!offByDefault.has(name):env[flag]==='true'}));
  const feeds=feedsFromEnv(env);
  return {version:manifest.version,publicSources:list,customTorznab:feeds.length,customJSONFeeds:customJSONFeeds(env).length,
    maxFeedsConfigured:50, maxCustomFeedsPerRequest:Math.max(1,Math.min(30,Number(env.MAX_CUSTOM_FEEDS_PER_REQUEST||16))),
    gatewayConfigured:Boolean(env.TORZNAB_ALL_URL),
    notes:['A listed provider is not proof its endpoint currently works.',
      'Cloudflare cannot solve browser challenges or access private trackers without authorized credentials.',
      'A Torznab meta-indexer such as Jackett or Prowlarr can aggregate hundreds of additional trackers.']};
}

/** HTML helpers are intentionally conservative: cannot pair a torrent with an unrelated magnet. */
export function parseLimeTorrentsHTML(html){
  const out=[];
  for(const row of String(html||'').matchAll(/<tr\s+bgcolor\s*=\s*["'][^"']*["']\s*>([\s\S]*?)<\/tr>/gi)){
    const body=row[1];
    const hash=body.match(/itorrents\.net\/torrent\/([0-9a-f]{40})\.torrent/i)?.[1];
    const a=body.match(/<a\s+href\s*=\s*["'](\/[^"']+\.html)["'][^>]*>([\s\S]*?)<\/a>/i);
    if(!hash || !a) continue;
    const title=cleanHTML(a[2]);
    const seeders=body.match(/<td[^>]*class\s*=\s*["'][^"']*tdseed[^"']*["'][^>]*>\s*([\d,]+)/i)?.[1]?.replace(/,/g,'');
    const sz=body.match(/([\d.,]+\s*(?:TiB|GiB|MiB|GB|MB|TB))\b/i)?.[1];
    const x=fromResult({title,hash,seeders,size_bytes:parseHumanSize(sz)},'LimeTorrents');
    if(x)out.push(x);
    if(out.length>=50)break;
  }
  return out;
}
async function searchLimeTorrents(q){
  const mirrors=['www.limetorrents.lol','www.limetorrents.pro','limetorrents.cc'];
  // Query mirrors in parallel to cap worst-case latency at one upstream timeout.
  const results=await Promise.allSettled(mirrors.map(async host=>{
    const html=await getHTML(`https://${host}/search/all/${encodeURIComponent(safeQuery(q))}/seeds/1/`);
    const torrents=parseLimeTorrentsHTML(html);
    if(!torrents.length && !/tt-name/i.test(html))throw Error('LimeTorrents listing not recognized');
    return torrents;
  }));
  // Mirrors can contain different releases. Keep all successful replies and
  // let aggregate() deduplicate by hash after title/episode verification.
  if(results.some(x=>x.status==='fulfilled'))return results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
  throw results.find(x=>x.status==='rejected')?.reason||Error('All LimeTorrents mirrors failed');
}

export function parse1337xListing(html){
  const table=String(html||'').match(/<tbody[^>]*>([\s\S]*?)<\/tbody>/i)?.[1]||'';
  const found=[];
  for(const m of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const a=m[1].match(/<a\b[^>]*href\s*=\s*["'](\/torrent\/[^"']+)["'][^>]*>([^<]+)<\/a>/i);
    if(!a)continue;
    const title=cleanHTML(a[2]);
    const path=a[1];
    const seeds=m[1].match(/<td\b[^>]*class\s*=\s*["'][^"']*coll-2[^"']*["'][^>]*>\s*([\d,]+)/i)?.[1]?.replace(/,/g,'');
    const size=m[1].match(/([\d.,]+\s*(?:GB|MB|TB|GiB))\b/i)?.[1];
    if(title&&path.startsWith('/torrent/'))found.push({title,path,seeders:Number(seeds)||0,size:parseHumanSize(size)});
    if(found.length>=12)break;
  }
  return found;
}
async function search1337x(q,target,env){
  const mirrors=['1337x.to','1337x.st','1337x.gd'];
  // Share one detail budget across the mirrors. Their listings often
  // contain the same rows, which would otherwise consume up to nine calls.
  const details=new Set();
  const results=await Promise.allSettled(mirrors.map(async host=>{
    const html=await getHTML(`https://${host}/search/${encodeURIComponent(safeQuery(q))}/1/`);
    const rows=parse1337xListing(html).filter(row=>verifyRelease(row,target,env.REQUIRE_YEAR!=='false'))
      .filter(row=>{
        if(details.size>=3 || details.has(row.path))return false;
        details.add(row.path);
        return true;
      });
    if(!rows.length){if(/<tbody/i.test(html))return [];throw Error('1337x listing unavailable');}
    const hits=await Promise.allSettled(rows.map(async row=>{
      const detail=await getHTML(`https://${host}${row.path}`);
      const magnet=entityDecode(detail.match(/href\s*=\s*["'](magnet:\?[^"']+)["']/i)?.[1]);
      return fromResult({title:row.title,magnetUrl:magnet,seeders:row.seeders,size_bytes:row.size},'1337x');
    }));
    return hits.flatMap(x=>x.status==='fulfilled'&&x.value?[x.value]:[]);
  }));
  if(results.some(x=>x.status==='fulfilled'))return results.flatMap(x=>x.status==='fulfilled'?x.value:[]);
  throw results.find(x=>x.status==='rejected')?.reason||Error('1337x mirrors blocked');
}

export function parseTorrentDownloadsJSON(payload){
  const list=Array.isArray(payload?.torrents)?payload.torrents:[];
  return list.slice(0,80).map(x=>fromResult({title:x.name,hash:x.hash,seeders:x.seeders,
    size_bytes:x.size,published:x.date},'TorrentDownloads')).filter(Boolean);
}
async function searchTorrentDownloads(q){
  const u=new URL('https://www.torrentdownloads.pro/api/torrents/search');
  u.searchParams.set('q',safeQuery(q));u.searchParams.set('limit','60');
  return parseTorrentDownloadsJSON(await getJSON(u.toString()));
}

export function parseSubsPleaseJSON(payload){
  if(!payload || Array.isArray(payload)||typeof payload!=='object')return [];
  const results=[];
  for(const entry of Object.values(payload)){
    if(!entry?.show)continue;
    const magnet=entry.downloads?.find(x=>x.res==='1080'&&x.magnet)?.magnet ||
      entry.downloads?.find(x=>x.magnet)?.magnet;
    const x=fromResult({title:`${entry.show} - ${entry.episode||''}`,magnetUrl:magnet,
      published:entry.release_date},'SubsPlease');
    if(x)results.push(x);
  }
  return results;
}
async function searchSubsPlease(q){
  const u=new URL('https://subsplease.org/api/');
  u.searchParams.set('tz','UTC');u.searchParams.set('f','search');u.searchParams.set('s',safeQuery(q));
  return parseSubsPleaseJSON(await getJSON(u.toString()));
}

async function searchTorrentProjectRSS(q){
  const u=new URL('https://torrentproject.se/');
  u.searchParams.set('s',safeQuery(q));u.searchParams.set('out','rss');
  return parseTorznab(await getXML(u.toString()),'TorrentProject RSS');
}
/** Alternate public mirrors are ONLY fallback if primary endpoint fails. */
async function searchEZTVAlternate(target){
  const u=new URL('https://eztvx.to/api/get-torrents');
  u.searchParams.set('imdb_id',target.imdb.replace(/^tt/,''));u.searchParams.set('limit','100');
  const data=await getJSON(u.toString());
  return (Array.isArray(data?.torrents)?data.torrents:[]).map(x=>fromResult({
    title:x.filename||x.title,magnetUrl:x.magnet_url,seeders:x.seeds,size_bytes:x.size_bytes,
    published:x.date_released_unix},'EZTV Alternate')).filter(Boolean);
}
async function searchYTSOfficial(target){
  const u=new URL('https://yts.mx/api/v2/list_movies.json');
  u.searchParams.set('query_term',target.imdb);u.searchParams.set('limit','20');
  const data=await getJSON(u.toString());
  const movies=Array.isArray(data?.data?.movies)?data.data.movies:[];
  return movies.filter(m=>m.imdb_code===target.imdb).flatMap(m=>(m.torrents||[]).map(t=>fromResult({
    title:`${m.title||m.title_english}.${m.year}.${t.quality||''}.${t.type||'WEB'}`,
    hash:t.hash,seeders:t.seeds,size_bytes:t.size_bytes},'YTS Official'))).filter(Boolean);
}

/** Optional user's own Jackett/Prowlarr "all" Torznab meta-indexer; one HTTP request
 * fans out to all trackers configured in that service. No external provider auto-installs.
 */
function gatewayFeed(env){
  if(!env.TORZNAB_ALL_URL)return null;
  try{
    const u=new URL(String(env.TORZNAB_ALL_URL));
    if(u.protocol!=='https:'||u.username||u.password||u.hostname==='localhost'||
      /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(u.hostname))return null;
    return {name:'Jackett/Prowlarr ALL',url:u.toString(),apikey:env.TORZNAB_ALL_API_KEY||''};
  }catch{return null;}
}

/** Optional JSON endpoint directory: for maintained public or personally authorized
 * search APIs that return infohashes. Stored as CUSTOM_JSON_FEEDS Worker Secret.
 * Example: [{"name":"example","url":"https://provider.example/api/search","queryParam":"q"}]
 */
function customJSONFeeds(env){
  try {
    const x=JSON.parse(String(env.CUSTOM_JSON_FEEDS||'[]'));
    return Array.isArray(x)?x.filter(feed=>{
      try {
        const url=new URL(String(feed.url||''));
        return url.protocol==='https:' && !url.username && !url.password &&
          !/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/.test(url.hostname)&&
          !/\.(?:local|internal|localhost)$/i.test(url.hostname);
      }catch{return false;}
    }).slice(0,24):[];
  }catch{return [];}
}
async function searchCustomJSON(q,feed){
  const u=new URL(feed.url);
  u.searchParams.set(/^[a-z][a-z0-9_]{0,31}$/i.test(feed.queryParam||'')?feed.queryParam:'q',safeQuery(q));
  const headers={};
  if(feed.apiKey && /^[a-z][a-z0-9-]{1,40}$/i.test(feed.apiKeyHeader||''))
    headers[feed.apiKeyHeader]=String(feed.apiKey);
  const response=await getJSON(u.toString(),{headers});
  const records=unpack(response).slice(0,100);
  return records.map(x=>fromResult(x,'JSON: '+String(feed.name||u.hostname).slice(0,40))).filter(Boolean);
}

// Supplement an index's original query, never replace it. A localized title
// is a search term only: language evidence still comes from each result.
function italianLookups(target, queries, checks, env) {
  if (env.ENABLE_ITALIAN_EXPANSION !== 'true' || queries.length < 2) return [];
  const [query,alt,other,otherAlt,last]=italianLookupTerms(target,normal);
  if(!query)return [];
  // Only extend enabled single-request sources. No mirrors, private feeds
  // or user credentials are added. Keep episode and year suffixes intact.
  const extra=[];
  function add(source, term, run) {
    if (term.length > 110 || !checks.some(c=>c.source===source) ||
        checks.some(c=>c.source===source && normal(c.query)===normal(term))) return;
    extra.push({source,query:term,run:()=>run(term)});
  }
  add('Bitsearch API', query, q=>searchBitsearch(q,target,env));
  add('Magnetz', alt, searchMagnetz);
  add('BT4G RSS', other, q=>searchBT4G(q,target));
  add('TheRarBg Search', otherAlt, searchRarbgText);
  add('SolidTorrents', last, searchSolidTorrents);
  return extra;
}

/** Re-use this plan for the stream endpoint and protected diagnostics. */
function searchPlan(target,env){
  const queries=makeQueries(target,env);
  const checks=[];
  if(env.ENABLE_CAULDRON_IT!=='false') checks.push({query:target.imdb,source:'Cauldron IT',run:()=>searchCauldronIT(target,providerFetch,verifyRelease)});
  // Four complementary torrent indexes; TorBox/TSP remain dormant without keys.
  // Search at most one or two query variants per provider to avoid 429 errors.
  const focused=selectBroadQueries(target,queries,2);
  // Alternate a redundant generic second lookup across indexes. Preserve
  // the primary search, real translations, dates for broadcasts and budgets.
  function regional(pair,hint) {
    if(env.ENABLE_ITALIAN_EXPANSION!=='true'||pair.length<2||target.imdb==='tt0887984'||
       (target.italianName&&normal(target.italianName)!==normal(target.aliases[0]))||
       target.italianAliases?.some(n=>normal(n)!==normal(target.aliases[0]))||
       (target.type==='movie'&&!target.year))return pair;
    const series=target.type==='series';
    const pad=n=>String(n).padStart(2,'0');
    const code=series?'S'+pad(target.season)+'E'+pad(target.episode):target.year;
    const main=target.aliases[0];
    const compact=main.replace(/\s*&\s*/g,' ').replace(/[:.]+/g,' ').replace(/\s+/g,' ').trim();
    if(!compact||/[\p{Cc}\p{Cf}]|:\/\/|magnet:\?/iu.test(main))return pair;
    // Keep distinct alternate titles. Punctuation variants are retained on
    // other sources and by the local matcher, including bilingual releases.
    if(target.aliases.slice(1).some(n=>normal(n)!==normal(main)&&!titleVariants(main,target.type,target.year).includes(n)))return pair;
    const localized=compact+' '+code+' '+hint;
    if(localized.length>110||pair.some(x=>normal(x)===normal(localized)))return pair;
    return [pair[0],localized,...pair.slice(2)];
  }
  if(env.ENABLE_TORBOX_SEARCH!=='false' && env.TORBOX_SEARCH_API_KEY){
    checks.push({query:target.imdb,source:'TorBox Search (IMDb)',run:()=>searchTorBoxByID(target,env)});
    for(const q of focused.slice(0,1))checks.push({query:q,source:'TorBox Search (query)',run:()=>searchTorBoxByQuery(q,env)});
  }
  if(env.ENABLE_TSP_SEARCH!=='false' && env.TSP_API_KEY){
    // With no localized title the second generic TSP request tends to repeat
    // a date/alternate already covered by other providers. Keep the primary,
    // broadcast and localized searches intact and never grow the call count.
    const tsp=focused.slice();
    if(env.ENABLE_ITALIAN_EXPANSION==='true'&&target.type==='series'&&
       target.imdb!=='tt0887984'&&tsp.length===2&&!target.italianAliases?.length&&
       (!target.italianName||normal(target.italianName)===normal(target.aliases[0]))&&
       !target.aliases.slice(1).some(n=>normal(n)!==normal(target.aliases[0]))){
      const localized=italianLookupTerms(target,normal)[0];
      if(localized&&localized.length<=110&&normal(localized)!==normal(tsp[0]))tsp[1]=localized;
    }
    for(const q of tsp) checks.push({query:q,source:'TSP Multi-Indexer',run:()=>searchTSP(q,env,target)});
  }
  if(env.ENABLE_BITTORRENTED!=='false')
    for(const q of regional(focused,'ITALIAN'))checks.push({query:q,source:'BitTorrented',run:()=>searchBitTorrented(q,target)});
  if(env.ENABLE_RARBG_SEARCH!=='false')
    for(const q of focused.slice(0,1))checks.push({query:q,source:'TheRarBg Search',run:()=>searchRarbgText(q)});
  // v1.0: more independent sources; one focused request each.
  if(env.ENABLE_LIMETORRENTS!=='false') for(const q of focused.slice(0,1))
    checks.push({query:q,source:'LimeTorrents',run:()=>searchLimeTorrents(q)});
  if(env.ENABLE_1337X==='true') for(const q of focused.slice(0,1))
    checks.push({query:q,source:'1337x',run:()=>search1337x(q,target,env)});
  if(env.ENABLE_TORRENTDOWNLOADS==='true')for(const q of focused.slice(0,1))
    checks.push({query:q,source:'TorrentDownloads',run:()=>searchTorrentDownloads(q)});
  if(env.ENABLE_SUBSPLEASE==='true' && target.type==='series')
    checks.push({query:target.aliases[0],source:'SubsPlease',run:()=>searchSubsPlease(target.aliases[0])});
  if(env.ENABLE_TORRENTPROJECT_RSS==='true')for(const q of focused.slice(0,1))
    checks.push({query:q,source:'TorrentProject RSS',run:()=>searchTorrentProjectRSS(q)});
  if(target.type==='series' && env.ENABLE_EZTV_ALTERNATE==='true')
    checks.push({query:target.imdb,source:'EZTV Alternate',run:()=>searchEZTVAlternate(target)});
  if(target.type==='movie' && env.ENABLE_YTS_OFFICIAL==='true')
    checks.push({query:target.imdb,source:'YTS Official',run:()=>searchYTSOfficial(target)});
  const knaben=queries.slice();
  if(env.ENABLE_ITALIAN_EXPANSION==='true'&&target.type==='series'&&target.imdb!=='tt0887984'&&
      target.season>0&&knaben.length>=6){
    const pack=(target.italianName||target.aliases[0]).replace(/\s*&\s*/g,' ')+' S'+String(target.season).padStart(2,'0')+' ITA';
    // Keep the first five slots, including the exact episode and its date.
    if(pack.length<=110&&(!target.italianName||normal(target.italianName)===normal(target.aliases[0]))&&!knaben.includes(pack))
      knaben[knaben.length-1]=pack;
  }
  if(env.ENABLE_KNABEN!=='false') for(const q of knaben) checks.push({query:q,source:'Knaben',run:()=>searchKnaben(q,target)});
  if(env.ENABLE_BITSEARCH==='true') for(const q of selectBroadQueries(target,queries,1)) checks.push({query:q,source:'Bitsearch API',run:()=>searchBitsearch(q,target,env)});
  if(target.type==='series' && env.ENABLE_EZTV!=='false') checks.push({query:target.imdb,source:'EZTV',run:()=>searchEZTV(target)});
  if(target.type==='movie' && env.ENABLE_YTS!=='false') checks.push({query:target.imdb,source:'YTS',run:()=>searchYTS(target)});
  if(env.ENABLE_RARBG!=='false') checks.push({query:target.imdb,source:'TheRarBg',run:()=>searchRarbg(target)});
  if(env.ENABLE_TORLOCK!=='false') checks.push({query:target.aliases[0],source:'Torlock',run:()=>searchTorlock(target)});
  // Query new generic indexes with at most two focused searches each, to avoid 429/rate limits.
  const broad=selectBroadQueries(target,queries,Math.max(1,Math.min(4,Number(env.EXTRA_SOURCE_QUERIES||3))));
  if(env.ENABLE_APIBAY!=='false') for(const q of regional(broad,'ITA'))
    checks.push({query:q,source:'APIBay',run:()=>searchAPIBay(q)});
  if(env.ENABLE_TORRENTSCSV!=='false') for(const q of regional(broad,'ITALIAN'))
    checks.push({query:q,source:'Torrents-CSV',run:()=>searchTorrentsCSV(q)});
  if(env.ENABLE_TORRENTPROJECT!=='false') for(const q of broad.slice(0,1))
    checks.push({query:q,source:'TorrentProject',run:()=>searchTorrentProject(q)});
  if(env.ENABLE_NYAA!=='false') checks.push({query:target.aliases[0],source:'Nyaa',run:()=>searchNyaa(target.aliases[0])});
  // Italy-first source: UIndex (best effort; website can require a browser challenge).
  if(env.ENABLE_UINDEX!=='false') checks.push({query:target.aliases[0],source:'UIndex',run:()=>searchUIndex(target)});
  // Independent magnet database and RSS metadata index.
  if(env.ENABLE_MAGNETZ!=='false') for(const q of broad.slice(0,1))
    checks.push({query:q,source:'Magnetz',run:()=>searchMagnetz(q)});
  if(env.ENABLE_BT4G!=='false') for(const q of broad.slice(0,1))
    checks.push({query:q,source:'BT4G RSS',run:()=>searchBT4G(q,target)});
  if(env.ENABLE_BTDIG!=='false') for(const q of broad.slice(0,2))
    checks.push({query:q,source:'BTDig (DHT)',run:()=>searchBTDig(q)});
  if(env.ENABLE_SOLIDTORRENTS!=='false') for(const q of broad.slice(0,1))
    checks.push({query:q,source:'SolidTorrents',run:()=>searchSolidTorrents(q)});
  if(env.ENABLE_BITSEARCH_WEB==='true') for(const q of broad.slice(0,1))
    checks.push({query:q,source:'BitSearch Web',run:()=>searchBitsearchWeb(q)});
  const gateway=gatewayFeed(env);
  if(gateway)checks.unshift({query:target.imdb,source:'Jackett/Prowlarr ALL',run:()=>searchCustomTorznab(target,gateway)});
  for(const feed of feedsFromEnv(env).slice(0,Math.max(1,Math.min(30,Number(env.MAX_CUSTOM_FEEDS_PER_REQUEST||16)))))
    checks.push({query:target.aliases[0],source:'Torznab: '+String(feed.name||'custom').slice(0,40),run:()=>searchCustomTorznab(target,feed)});
  for(const feed of customJSONFeeds(env).slice(0,Math.max(1,Math.min(16,Number(env.MAX_JSON_FEEDS_PER_REQUEST||8)))))
    checks.push({query:focused[0],source:'JSON: '+String(feed.name||'custom').slice(0,40),run:()=>searchCustomJSON(focused[0],feed)});
  // Prioritize personally configured indexers over generic broad searches.
  const priority=checks.filter(x=>x.source==='Jackett/Prowlarr ALL'||x.source.startsWith('Torznab: ')||x.source.startsWith('JSON: '));
  // Start the high-yield title and IMDb lookups before slow HTML-only adapters.
  // Stable sort preserves which query runs first within each provider.
  const early=new Set(['Cauldron IT','EZTV Alternate','EZTV','YTS','YTS Official','Knaben','Torlock','TSP Multi-Indexer']);
  const generic=checks.filter(x=>!priority.includes(x))
    .sort((a,b)=>Number(early.has(b.source))-Number(early.has(a.source)));
  // Preserve all existing queries and their priority when the budget is tight.
  const limit=Math.max(12,Math.min(90,Number(env.MAX_PROVIDER_REQUESTS||44)));
  const scheduled=[...priority,...generic].slice(0,limit);
  // Both multi-mirror sources open two additional connections. Leave space
  // for metadata, details, track checks and the optional category lookup.
  const listingCalls=scheduled.reduce((n,c)=>n+(['1337x','LimeTorrents'].includes(c.source)?3:1),0);
  const room=Math.max(0,40-listingCalls-(tracksEnabled(env)?2:0));
  const extra=italianLookups(target,queries,scheduled,env).slice(0,Math.min(room,limit-scheduled.length));
  return {queries,checks:[...scheduled,...extra]};
}

/** TheTVDB aired order for Le Iene S26 (2022-23), keyed by IMDb series ID.
 * Cinemeta sometimes uses a different season numbering, so its episode list has no matching date.
 * Source: thetvdb.com/series/306607-show/seasons/official/26 .
 */
const knownItalianBroadcasts=Object.freeze({
  tt0887984: Object.freeze({
    26: Object.freeze([
      '2022-10-04','2022-10-11','2022-10-18','2022-10-25',
      '2022-11-01','2022-11-08','2022-11-15','2022-11-22','2022-11-29',
      '2022-12-06','2022-12-13','2023-01-10','2023-01-17','2023-01-24',
      '2023-01-31','2023-02-07','2023-02-10','2023-02-14','2023-02-21',
      '2023-02-28','2023-03-07','2023-03-14','2023-03-21','2023-03-28',
      '2023-04-04','2023-04-11','2023-04-18','2023-04-25','2023-05-02',
      '2023-05-09','2023-05-16','2023-05-23'
    ])
  })
});
// Sparse, independently verified aired-order dates not covered by the dense season list.
// TheTVDB: https://thetvdb.com/series/306607-show/allseasons/official
const verifiedBroadcastDates=Object.freeze({
  tt0887984: Object.freeze({'28:10':'2024-12-01'})
});
function getBroadcastOverride(imdb,season,episode,env){
  const known=verifiedBroadcastDates[imdb]?.[`${season}:${episode}`] ||
    knownItalianBroadcasts[imdb]?.[season]?.[episode-1] || null;
  let custom=null;
  if(env.EPISODE_DATE_OVERRIDES){
    try {
      const value=JSON.parse(env.EPISODE_DATE_OVERRIDES)[imdb]?.[`${season}:${episode}`];
      if(/^\d{4}-\d{2}-\d{2}$/.test(value))custom=value;
    }catch{}
  }
  return custom || known;
}

// A provider can stall during either fetch() or response.json(). The race
// also protects the search when the underlying client ignores cancellation.
async function targetJSON(url,until) {
  if(!Number.isFinite(until))return getJSON(url);
  const ms=Math.min(4500,Math.floor(until-Date.now()));
  if(ms<80)return null;
  const controller=new AbortController();
  let timer;
  try {
    const stop=new Promise(resolve=>{
      timer=setTimeout(()=>{resolve(null);controller.abort();},ms);
    });
    return await Promise.race([getJSON(url,{signal:controller.signal,timeoutMs:ms}),stop]);
  }finally{clearTimeout(timer);}
}

async function getTarget(type, id, env, deadline) {
  const m=id.match(/^(tt\d{6,12})(?::(\d+):(\d+))?$/);
  if(!m || (type==='series' && (!m[2] || !m[3])) || (type==='movie' && m[2])) return null;
  const imdb=m[1];
  const timed=Number.isFinite(deadline);
  // Cinemeta is an external dependency; never lose a verified official TV
  // episode link solely because metadata temporarily fails.
  let meta;
  try {
    const metaJson=await targetJSON(`https://v3-cinemeta.strem.io/meta/${type}/${imdb}.json`,timed?deadline-2000:Infinity);
    meta=metaJson?.meta;
    if((meta?.id&&meta.id!==imdb)||(meta?.imdb_id&&meta.imdb_id!==imdb)||(meta?.type&&meta.type!==type))meta=null;
  } catch (error) {
    if(imdb!=='tt0887984' || type!=='series')throw error;
  }
  if(!meta?.name && imdb==='tt0887984' && type==='series')
    meta={name:'Le Iene',originalName:'Le Iene',releaseInfo:'1997',videos:[]};
  if(typeof meta?.name!=='string'||!meta.name.trim()) return null;
  const year = [meta.releaseInfo,meta.year,meta.released,meta.releaseDate].map(getYear).find(Boolean);
  const aliases = [meta.name,meta.originalName,meta.originalTitle];
  if(imdb==='tt0887984') aliases.push('Le Iene Show','Le Iene','LeIene');
  if(aliases.some(x=>/masterchef\s*(?:italia|italy)/i.test(normal(x))))
    aliases.push('MasterChef Italia','MasterChef Italy','Masterchef Italia');
  if(env.EXTRA_ALIASES) {
    try {
      const extra=JSON.parse(env.EXTRA_ALIASES);
      if(Array.isArray(extra?.[imdb])) aliases.push(...extra[imdb].filter(x=>typeof x==='string').slice(0,12));
    }catch{} // Ignore malformed optional alias configuration.
  }
  const video=type==='series' && Array.isArray(meta.videos) ? meta.videos.find(v=>
    Number(v.season)===Number(m[2]) && Number(v.episode)===Number(m[3])) : null;
  let exactMinutes=runtimeMinutes(type==='movie'?meta.runtime:video?.runtime);
  const averageMinutes=type==='series'&&Number(m[2])>0?runtimeMinutes(meta.runtime):undefined;
  let airedDate= typeof video?.released==='string' && /^\d{4}-\d{2}-\d{2}/.test(video.released)
    ? video.released.slice(0,10) : null;
  if(!airedDate && video?.name) airedDate=releaseDates(video.name)[0]||null;
  // Aired-order override wins over conflicting metadata providers for this episode.
  airedDate=getBroadcastOverride(imdb,Number(m[2]||0),Number(m[3]||0),env)||airedDate;
  // Only after the catalog confirms the target, run the two independent
  // enrichments concurrently. All optional calls share one time budget.
  const until=timed?Math.min(Date.now()+1500,deadline-3000):Infinity;
  const optional=url=>targetJSON(url,until).catch(()=>null);
  const validId=value=>Number.isSafeInteger(value)&&value>0;
  async function mazeEpisode(){
    if(type!=='series'||airedDate||env.ENABLE_TVMAZE==='false')return;
    const show=await optional(`https://api.tvmaze.com/lookup/shows?imdb=${imdb}`);
    if(!validId(show?.id)||show.externals?.imdb!==imdb)return;
    const ep=await optional(`https://api.tvmaze.com/shows/${show.id}/episodebynumber?season=${+m[2]}&number=${+m[3]}`);
    return {name:show.name,ep};
  }
  async function translations(){
    if(!env.TMDB_API_KEY)return;
    const params=new URLSearchParams({api_key:env.TMDB_API_KEY,external_source:'imdb_id',language:'it-IT'});
    const resolved=await optional(`https://api.themoviedb.org/3/find/${imdb}?${params}`);
    const info=(type==='movie'?resolved?.movie_results:resolved?.tv_results)?.[0];
    if(!validId(info?.id)||(info.imdb_id&&info.imdb_id!==imdb))return;
    const base=type==='movie'?'movie':'tv';
    const alt=await optional(`https://api.themoviedb.org/3/${base}/${info.id}/alternative_titles?api_key=${encodeURIComponent(env.TMDB_API_KEY)}`);
    return {info,alt};
  }
  // Merge in fixed priority order regardless of which response arrived first.
  const [maze,translated]=await Promise.all([mazeEpisode(),translations()]);
  if(maze){
    aliases.push(maze.name);
    const {ep}=maze;
    if(ep?.season===+m[2]&&ep.number===+m[3]){
      if(/^\d{4}-\d{2}-\d{2}$/.test(ep.airdate||'')) airedDate=ep.airdate;
      exactMinutes??=runtimeMinutes(ep.runtime);
    }
  }
  let italianName;
  let italianAliases=[];
  if(translated){
    const {info,alt}=translated;
    italianName=String(info.title||info.name||'').trim();
    aliases.splice(1,0,italianName);
    aliases.push(info.original_title,info.original_name);
    const rows=alt?.titles||alt?.results;
    const titles=Array.isArray(rows)&&(!alt.id||alt.id===info.id)?rows.filter(t=>typeof t?.title==='string'):[];
    const countries=['IT','US','GB','FR','ES','DE','JP','KR','IN','CN','BR'];
    const preferred=countries.flatMap(country=>titles.filter(x=>x.iso_3166_1===country).map(x=>x.title));
    aliases.push(...unique(preferred).slice(0,12));
    italianAliases=unique(titles.filter(t=>t.iso_3166_1==='IT').map(t=>t.title.trim())).slice(0,12);
    // As before, only look up the TMDB episode if the TVmaze date is missing.
    if(type==='series'&&!airedDate&&alt){
      const ep=await optional(`https://api.themoviedb.org/3/tv/${info.id}/season/${+m[2]}/episode/${+m[3]}?api_key=${encodeURIComponent(env.TMDB_API_KEY)}`);
      if(ep?.season_number===+m[2]&&ep.episode_number===+m[3]){
        if(/^\d{4}-\d{2}-\d{2}$/.test(ep.air_date||'')) airedDate=ep.air_date;
        exactMinutes??=runtimeMinutes(ep.runtime);
      }
    }
  }
  // The account may have no TMDB binding. Only use localized names for
  // known public IDs of the same kind after the catalog confirms the target.
  if(env.ENABLE_ITALIAN_EXPANSION==='true'){
    const local=localTitles(imdb,type);
    if(local.length){
      const translatedName=local.find(s=>normal(s)!==normal(meta.name));
      if(!italianName||normal(italianName)===normal(meta.name)){
        italianName=translatedName||italianName;
        if(translatedName)aliases.splice(1,0,translatedName);
      }
      aliases.push(...local);
      italianAliases=unique([...italianAliases,...local]).slice(0,12);
    }
  }
  const usable=unique(aliases.map(x=>String(x||'').trim()).filter(x=>normal(x).length>=2));
  const sharedAirDate=!!(type==='series' && airedDate && Array.isArray(meta.videos) &&
    meta.videos.some(v=>v?.released?.slice?.(0,10)===airedDate &&
      (Number(v.season)!==Number(m[2]) || Number(v.episode)!==Number(m[3]))));
  return {imdb,type,year,runtimeMinutes:exactMinutes??averageMinutes,runtimeAverage:!exactMinutes&&!!averageMinutes,
    italianName,italianAliases,season:Number(m[2]||0),episode:Number(m[3]||0),aliases:unique([...usable,...usable.flatMap(x=>titleVariants(x,type,year))]),airedDate,sharedAirDate};
}
function makeQueries(target,env) {
  const max=Math.max(1,Math.min(10,Number(env.MAX_QUERIES||8)));
  const names=unique(target.aliases).slice(0,5);
  const main=names[0];
  const queries=[];
  if(target.type==='movie') {
    for(const name of names) queries.push(target.year?`${name} ${target.year}`:name);
    queries.push([main,target.year,'ITA'].filter(Boolean).join(' '),main);
  } else {
    const ep=`S${String(target.season).padStart(2,'0')}E${String(target.episode).padStart(2,'0')}`;
    // Both episode-code and broadcast-date release conventions must survive MAX_QUERIES.
    const code=names.map(name=>name+' '+ep);
    const alternate=main+' '+target.season+'x'+String(target.episode).padStart(2,'0');
    const date=[];
    if(target.airedDate && !target.sharedAirDate){
      const [y,m,d]=target.airedDate.split('-');
      const day=String(+d), month=monthNames[+m-1];
      date.push(`${main} ${d}.${m}.${y}`,`${main} ${day} ${month} ${y}`);
      if(names[1])date.push(`${names[1]} ${day} ${month} ${y}`);
      date.push(`${main} ${y}.${m}.${d}`);
    }
    // Broadcast shows often use full dates, while reality/fiction uses SxxEyy.
    const broadcastFirst=target.imdb==='tt0887984';
    if(broadcastFirst)queries.push(...date.slice(0,2),...code.slice(0,2),alternate,...date.slice(2));
    else queries.push(...code.slice(0,2),...date.slice(0,1),alternate,code[0]+' ITA',...code.slice(2),...date.slice(1));
    queries.push(`${main} ${target.airedDate?.slice(0,4)||''}`.trim(),main);
  }
  // Keep the two original title lookups and the broadcast date ahead of language hints.
  if(target.italianName && normal(target.italianName)!==normal(main) && target.imdb!=='tt0887984') {
    const suffix=target.type==='movie'?target.year:'S'+String(target.season).padStart(2,'0')+'E'+String(target.episode).padStart(2,'0');
    queries.splice(target.type==='movie'?2:5,0,[target.italianName,suffix,'ITA'].filter(Boolean).join(' '));
  }
  return unique(queries).slice(0,max);
}
function selectBroadQueries(target,queries,limit){
  if(target.type==='movie')return queries.slice(0,limit);
  const ep=queries.find(x=>/\bS\d{2}E\d{2,3}\b/i.test(x));
  const dated=queries.find(x=>/\d{1,2}\.\d{1,2}\.\d{4}|\b(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b/i.test(x));
  // Most indexers get just two queries. Alternate an episode search in the
  // second language with a date-based search on broadcast shows.
  const alternate=queries.find(x=>x!==ep && /\bS\d{2}E\d{2,3}$/i.test(x));
  const preferred=target.imdb==='tt0887984'?[dated,ep]:[ep,alternate,dated];
  return unique([...preferred,...queries]).slice(0,limit);
}

// Optional spelling variants are bounded, never used to ignore an episode or a year.
export function titleVariants(name,type,year) {
  const values = [name];
  if (/\s*&\s*/.test(name)) {
    for (const join of [' ', ' e ', ' and ', ' und ']) values.push(name.replace(/\s*&\s*/g,join));
  }
  if (type==='movie' && year) {
    const roman=['','','II','III','IV','V','VI','VII','VIII','IX','X'];
    const m=name.match(/^(.{3,}?)\s+(II|III|IV|V|VI|VII|VIII|IX|X|[2-9]|10)$/);
    if(m) values.push(m[1]+' '+(roman.indexOf(m[2])>0?roman.indexOf(m[2]):roman[+m[2]]));
  }
  return unique(values);
}

const richness=value=>Number(value.includes('ITA?'))+Number(value.includes('ENG?'));
const betterRelease=(a,b)=>a.score>b.score || (a.score===b.score && richness(a.tags)>richness(b.tags));

// Keep explicit indices separate until the exact runtime and library checks
// have finished. Sources and seed counts still belong to the whole torrent.
function releaseFiles(entries,target,env) {
  const found=new Map();
  for(const item of entries){
    if (!item || !/^[a-f0-9]{40}$/i.test(item.hash||'') || /^0+$/.test(item.hash)) continue;
    if(item.fileIdx!==undefined&&(!Number.isSafeInteger(item.fileIdx)||item.fileIdx<0))continue;
    const matched=verifyRelease(item,target,env.REQUIRE_YEAR!=='false');
    if(!matched)continue;
    const hash=item.hash.toLowerCase();
    const group=found.get(hash)??{files:new Map(),sources:new Set(),seeders:0};
    if(item.source)group.sources.add(item.source);
    group.seeders=Math.max(group.seeders,item.seeders||0);
    const prev=group.files.get(item.fileIdx);
    const row={...item,hash,score:rank(item),tags:langTags(matched.remainder)};
    const [merged,other]=prev&&!betterRelease(row,prev)?[prev,row]:[row,prev];
    if(other){
      merged.size=merged.size||other.size;
      const seconds=fileSeconds(merged.durationSeconds)??fileSeconds(other.durationSeconds);
      if(seconds)merged.durationSeconds=seconds;
    }
    group.files.set(item.fileIdx,merged);
    found.set(hash,group);
  }
  const releases=[];
  for(const {files,sources,seeders} of found.values()){
    for(const row of files.values()){
      if(row.fileIdx===undefined&&files.size>1)continue;
      releases.push({...row,sources,seeders});
    }
  }
  return releases;
}

function inspectedSummary(row,inspection) {
  const hit=inspection?.results?.get(row.hash);
  if(hit?.indexedOnly&&row.fileIdx!==hit.fileId)return null;
  return hit&&(!hit.multi||row.fileIdx===undefined||row.fileIdx===hit.fileId)?hit.summary:null;
}

// An unidentified main track is not proof of the language in a filename.
// Keep that hint only if it cannot be explained by another measured role.
function allowAudioHint(summary,code) {
  if(!summary)return true;
  const {audio=[]}=summary;
  if(audio.length&&!audio.includes('und'))return false;
  return !['subtitles','forced','commentary','descriptive'].some(k=>summary[k]?.includes(code));
}

function rankedReleases(files,knownTracks,inspection,reference){
  const picked=new Map(),now=Date.now();
  for(const row of files){
    if(inspection?.conflicts?.has(row.hash)||inspection?.conflictRows?.has(row))continue;
    const saved=knownTracks?.get(row.hash);
    const summary=inspectedSummary(row,inspection)??
      (saved?.until>now&&saved.fileIdx===row.fileIdx?saved.summary:null);
    const seconds=fileSeconds(summary?.durationSeconds)??fileSeconds(row.durationSeconds);
    const offTime=!!(seconds&&reference&&!fitsRuntime(reference,seconds,row.title));
    const previous=picked.get(row.hash);
    // A verified Italian track can belong to a lower resolution file in
    // the same pack. It is not available on the other index. Never let a
    // language preference override a timing conflict. Only use measured audio.
    const language=summary?.audio?.includes('it')?2:summary?.audio?.includes('en')?1:0;
    if(!previous||(previous.offTime&&!offTime)||
      (previous.offTime===offTime&&(language>previous.language||
        (language===previous.language&&betterRelease(row,previous.row)))))
      picked.set(row.hash,{row,summary,seconds,offTime,language});
  }
  const ordered=[...picked.values()];
  for(const {row} of ordered)row.score=rank(row);
  return ordered.sort((a,b)=>b.row.score-a.row.score);
}

function selectReleases(files,target,env,knownTracks,inspection,reference=referenceFor(target)) {
  const cap=Math.min(160,Math.max(1,Math.floor(Number(env.RESULT_LIMIT)||50)));
  const ranked=rankedReleases(files,knownTracks,inspection,reference);
  const rows=ranked.map(item=>item.row);
  if(rows.length<=cap)return rows;
  const all=[],seen=new Set(),groups=new Map(),deferred=[],measured=new Map();
  for(const {row,summary,seconds,offTime} of ranked){
    if(offTime){deferred.push(row);continue;}
    if(summary)measured.set(row,summary);
    // Similar reports under different hashes are still independent sources.
    // Only defer an apparent copy when competing for limited slots. Never
    // infer equivalence from a filename or byte count without matching timing.
    let copy=false;
    if(seconds&&Number.isSafeInteger(row.size)&&row.size>0){
      const signature=JSON.stringify([row.title.trim().toLowerCase(),row.size,seconds,
        summary?.audio,summary?.subtitles,summary?.forced,summary?.commentary,summary?.descriptive]);
      copy=seen.has(signature);
      seen.add(signature);
    }
    // Diversify within equivalent language slots only. For example, never
    // displace confirmed Italian audio with a guess or French-only release.
    const language=summary?.audio?.length&&!summary.audio.includes('und')
      ? 'audio:'+summary.audio.join('/') : 'hint:'+row.tags;
    if(copy&&!groups.has(language))groups.set(language,{slots:[],unique:[],copies:[]});
    const group=groups.get(language);
    if(group){
      group.slots.push(all.length);
      (copy?group.copies:group.unique).push(row);
    }
    all.push(row);
  }
  for(const {slots,unique,copies} of groups.values()){
    const order=unique.concat(copies);
    slots.forEach((slot,i)=>{all[slot]=order[i];});
  }
  // Reserve room for IT, EN and compact IT editions before AIO applies profile filters.
  const selected=new Set();
  const reserve=(matches,n,rows=all)=>{
    for(const row of rows){
      if(n<=0||selected.size>=cap)break;
      if(matches(row)){selected.add(row);n--;}
    }
  };
  // A file with known Italian audio should not be lost before enrichment
  // just because its name is unlabelled or an index incorrectly says ENG.
  const speaks=(row,code,hint)=>{
    const summary=measured.get(row);
    if(summary?.audio?.includes(code))return true;
    return allowAudioHint(summary,code)&&row.tags.includes(hint);
  };
  const ita=row=>speaks(row,'it','ITA?');
  const bytes=target.type==='movie'?5e9:2.2e9;
  const prefer=code=>measured.size?all.filter(row=>measured.get(row)?.audio?.includes(code))
    .concat(all.filter(row=>!measured.get(row)?.audio?.includes(code))):all;
  const preferred=prefer('it');
  reserve(ita,Math.ceil(cap/4),preferred);
  reserve(row=>ita(row)&&row.size>0&&row.size<=bytes,Math.ceil(cap/5),preferred);
  reserve(row=>speaks(row,'en','ENG?'),Math.ceil(cap/4),prefer('en'));
  // Keep distinct multilingual releases as a fallback without marking them ITA.
  reserve(row=>row.tags==='MULTI?',Math.floor(cap/10));
  // Fill the remaining slots with confirmed matches before unrelated
  // releases. The final order (including the user's EN/IT preference)
  // remains up to AIOStreams. Preserve the existing IT and EN reserves.
  reserve(row=>measured.get(row)?.audio?.includes('it'),cap);
  reserve(row=>measured.get(row)?.audio?.includes('en'),cap);
  // Fill available places with further Italian leads after preserving the
  // English and multilingual reserves. Keep subtitle-only results separate.
  if(env.ENABLE_ITALIAN_EXPANSION==='true'){
    reserve(ita,cap);
    reserve(row=>measured.get(row)?.subtitles?.includes('it'),cap);
  }
  reserve(()=>true,cap);
  // Keep spare slots available to the queue for correcting provider hints.
  // checkedStreams still enforces the measured runtime on every response.
  reserve(()=>true,cap,deferred);
  return rows.filter(row=>selected.has(row));
}

export function aggregate(entries,target,env={},knownTracks) {
  return selectReleases(releaseFiles(entries,target,env),target,env,knownTracks);
}

// A single slow provider must not make AIOStreams discard the whole response.
// Retain the original provider order even when responses arrive out of order.
async function collectEntries(checks,deadline,onBatch) {
  const remaining=deadline-Date.now();
  if(remaining<=0)return [];
  const results=[];
  let timer;
  const complete=Promise.allSettled(checks.map(async ({run},i)=>{
    results[i]=await run();
    if(Array.isArray(results[i]))onBatch?.(results[i]);
  }));
  try{
    await Promise.race([complete,new Promise(resolve=>{timer=setTimeout(resolve,remaining);})]);
    return results.flat();
  }finally{clearTimeout(timer);}
}

// AIO Custom combines language flags with the parsed filename. Strip conflicting
// language hints only in the release suffix, never in the title or actual file.
function audioFilename(title,summary) {
  const start=title.replace(/_/g,' ').search(/\b(?:s\d{1,2}[ .-]*(?:e|ep|episode|episodio)[ .-]*\d{1,3}|\d{1,2}x\d{1,3}|(?:stagione|season)[ .-]*\d{1,2}|(?:19|20)\d{2}|(?:2160|1080|720|480)p)\b/i);
  if(start<0)return title;
  const it=allowAudioHint(summary,'it'),en=allowAudioHint(summary,'en');
  if(it&&en)return title;
  let suffix=title.slice(start);
  suffix=suffix.replace(/(?<![a-z0-9])(?:itaeng|engita)(?![a-z0-9])/gi,it?'ITA':en?'ENG':'')
    .replace(/(?<![a-z0-9])(?:audio|dubbed|dub)(ita|eng|italian|italiano|english|inglese)(?![a-z0-9])/gi,'$1')
    .replace(/(?<![a-z0-9])(ita|eng|italian|italiano|english|inglese)(?:audio|dubbed|dub)(?![a-z0-9])/gi,'$1');
  if(!it)suffix=suffix.replace(/🇮🇹|(?<![a-z0-9])it(?:a(?:lian[oai]?)?)?(?![a-z0-9])/gi,'');
  if(!en)suffix=suffix.replace(/🇬🇧|🇺🇸|(?<![a-z0-9])(?:en(?:g(?:lish)?)?|inglese)(?![a-z0-9])/gi,'');
  if(!it&&!en)suffix=suffix.replace(/(?<![a-z0-9])(?:multi(?:audio|\d+)?|dual(?:[ ._-]*audio)?|sub(?:s|titles?)?|sottotitol[io])(?![a-z0-9])/gi,'');
  suffix=suffix
    .replace(/([_ .])[_ .]+/g,'$1').replace(/[ ._-]+$/,'');
  return title.slice(0,start)+suffix;
}

export async function search(target,env={},deadline=Date.now()+6500,probe=beginInspection(env,deadline),report={},knownTracks) {
  const {checks}=searchPlan(target,env);
  const lookup=episodeRuntime(target,env,deadline,getJSON).catch(()=>undefined);
  const matches=title=>verifyRelease({title},target,env.REQUIRE_YEAR!=='false');
  const entries=await collectEntries(checks,deadline,rows=>probe?.add(rows,matches));
  // finish only joins already-started checks and compares local library names.
  // Apply the cap afterwards so a newly verified dub can displace a guess.
  const files=releaseFiles(entries,target,env);
  const inspection=await probe?.finish(files,target).catch(()=>null);
  const exact=await lookup;
  report.reference=referenceFor(exact?{...target,runtimeMinutes:exact,runtimeAverage:false}:target);
  report.status=inspection?.status??'off';
  const found=selectReleases(files,target,env,knownTracks,inspection,report.reference);
  if(background(env))report.candidates=found.map(candidate);
  const raw = found.map(x=>{
    const summary=inspectedSummary(x,inspection);
    const labels=summary?trackLabels(summary,x.source):null;
    const filename=summary?audioFilename(x.title,summary):x.title;
    const description=summary?x.title.replace(/[\u{1F1E6}-\u{1F1FF}]/gu,''):x.title;
    return {name:`DeepSearch | ${quality(x.title)}`,
      description:`${description}\n${[...x.sources].join(' + ')} · ${x.size?(x.size/(1024**3)).toFixed(2)+' GB · ':''}${x.seeders} seed · ${labels?.text??x.tags}`,
      infoHash:x.hash,
      ...(x.fileIdx!==undefined?{fileIdx:x.fileIdx}:{}),
      behaviorHints:{filename,seeders:x.seeders,indexer:labels?.indexer??x.source,
        ...(summary?{deepSearchTracks:summary,deepSearchTrackSource:'file'}:{}),
        ...(fileSeconds(x.durationSeconds)?{duration:x.durationSeconds}:{}),
        ...(x.size!==undefined?{folderSize:x.size}:{}),
        ...(x.published && !Number.isNaN(Date.parse(String(x.published)))?{publishDate:new Date(x.published).toISOString()}:{}),
      }};
  });
  // With the queue enabled, apply the check after merging saved file data.
  // Cache the raw list so an indexer's hint never masks a later measurement.
  const torrentStreams=background(env)?raw:checkedStreams(raw,report.reference);
  if(env.OFFICIAL_IN_STREAMS==='false')return torrentStreams;
  const handVerified=officialStreamsForTarget(target,env);
  const located=env.WATCHMODE_API_KEY && env.ENABLE_WATCHMODE!=='false'
    ? await lookupFreeOfficialSources(target,env):[];
  const deduped=uniqueOfficialStreams([...located,...handVerified]);
  // An exact, independently verified page can be prioritized; generic programme
  // archives and unverified search pages never suppress legitimate torrents.
  const specific=deduped.filter(x=>x.deepsearchExact===true);
  const broad=deduped.filter(x=>x.deepsearchExact!==true);
  const stripInternal=x=>{const {deepsearchExact,...stream}=x;return stream;};
  return env.OFFICIAL_FIRST==='false'
    ? [...torrentStreams,...deduped.map(stripInternal)]
    : [...specific.map(stripInternal),...torrentStreams,...broad.map(stripInternal)];
}

function safeDiagnostic(error){
  if(error?.name==='AbortError')return 'timeout';
  const msg=String(error?.message||'');
  return /^HTTP [0-9]{3}$/.test(msg)?msg:'provider unavailable';
}

/** Protected diagnostics: explain where a zero-result search breaks without exposing keys or hashes. */
export async function diagnose(type, id, env={}) {
  let target;
  try {
    target=await getTarget(type,id,env);
    if (!target) return {ok:false,stage:'metadata',message:'Invalid ID or no metadata returned'};
  } catch (error) {
    return {ok:false,stage:'metadata',message:safeDiagnostic(error)};
  }
  const {queries,checks}=searchPlan(target,env);
  const outcomes=await Promise.all(checks.map(async ({query,source,run})=>{
    try {
      const entries=await run();
      const accepted=entries.filter(x=>verifyRelease(x,target,env.REQUIRE_YEAR!=='false'));
      return {query,source,received:entries.length,accepted:accepted.length,
        exampleTitles:entries.slice(0,2).map(x=>x.title)};
    } catch (error) {
      return {query,source,error:safeDiagnostic(error)};
    }
  }));
  return {ok:true,metadata:{title:target.aliases[0],year:target.year??null,type,airDate:target.airedDate??null,
     aliases:target.aliases,runtime:referenceFor(target)},queries,providers:outcomes,
     acceptedTotal:outcomes.reduce((n,x)=>n+(x.accepted||0),0),
     officialLinks:officialStreamsForTarget(target,env).map(x=>({name:x.name,externalUrl:x.externalUrl,description:x.description})),
     officialProviderCount:OFFICIAL_PROVIDERS.length,watchmodeConfigured:Boolean(env.WATCHMODE_API_KEY),
     sourceCount:publicSourceStatus.length,requestsScheduled:checks.length,
     optionalTorrentSources:{torBoxSearchConfigured:Boolean(env.TORBOX_SEARCH_API_KEY),
       tspSearchConfigured:Boolean(env.TSP_API_KEY)},
     note:'Diagnostic counts include duplicates. The ordinary stream endpoint deduplicates by infoHash. Official links are external web pages, never torrent results.'};
}

/** Official links: deliberately NOT torrents or extracted DRM media.  These are
 * hand-verified canonical provider pages and a small set of direct episode pages.
 * No automated scraping, site access bypass, cookie harvesting or re-hosting.
 * An archive/search link is NEVER represented as a verified episode stream.
 */
/** Search gateways for official catalogues. These are site-restricted SEARCH links,
 * never claims that a programme or a particular episode can currently be played.
 * Each destination corresponds to an official domain checked at release time.
 */
export const OFFICIAL_PROVIDERS=Object.freeze([
  {id:'mediaset',label:'Mediaset Infinity',domain:'mediasetinfinity.mediaset.it',category:'TV italiana'},
  {id:'raiplay',label:'RaiPlay',domain:'www.raiplay.it',category:'TV italiana'},
  {id:'dmax',label:'DMAX / discovery+',domain:'www.discoveryplus.com',category:'Discovery'},
  {id:'realtime',label:'Real Time / discovery+',domain:'www.discoveryplus.com',category:'Discovery'},
  {id:'nove',label:'NOVE / discovery+',domain:'www.discoveryplus.com',category:'Discovery'},
  {id:'foodnetwork',label:'Food Network / discovery+',domain:'www.discoveryplus.com',category:'Discovery'},
  {id:'discovery',label:'discovery+',domain:'www.discoveryplus.com',category:'Discovery'},
  {id:'la7',label:'LA7',domain:'www.la7.it',category:'TV italiana'},
  {id:'tv8',label:'TV8',domain:'www.tv8.it',category:'TV italiana'},
  {id:'pluto',label:'Pluto TV',domain:'pluto.tv',category:'Film e serie gratis'},
  {id:'rakuten',label:'Rakuten TV Gratis',domain:'www.rakuten.tv',category:'Film e serie gratis'},
  {id:'plex',label:'Plex TV gratis',domain:'watch.plex.tv',category:'Film e serie gratis'},
  {id:'arte',label:'ARTE',domain:'www.arte.tv',category:'Documentari e cultura'},
  {id:'chili',label:'CHILI Gratis',domain:'www.chili.com',category:'Film e serie gratis'},
  {id:'serially',label:'Serially',domain:'www.serially.it',category:'Film e serie gratis'},
  {id:'filmzie',label:'Filmzie',domain:'filmzie.com',category:'Film e serie gratis'}
]);
const OFFICIAL_PROGRAMS=Object.freeze([
  {
    key:'le-iene',imdb:'tt0887984',aliases:['Le Iene','Le Iene Show','LeIene'],
    service:'Mediaset Infinity',
    programUrl:'https://mediasetinfinity.mediaset.it/programmi-tv/leiene_SE000000000061',
    archiveUrl:'https://www.iene.mediaset.it/puntate/',
    // Exact episode pages verified against Mediaset Infinity on 2026-11-16.
    episodeUrls:{
      // Verified exact 2024 episode: 1 December 2024 = TheTVDB S28E10.
      // https://www.iene.mediaset.it/video/puntata-dell-1-dicembre_1361511.shtml
      '2024-12-01':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-dell-1-dicembre_F313525401001001',
      '2026-09-24':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-24-settembre_F314731701000101',
      '2026-10-01':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-dell1-ottobre_F314731701000201',
      '2026-10-08':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-dell8-ottobre_F314731701000301',
      '2026-10-15':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-15-ottobre_F314731701000401',
      '2026-10-22':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-22-ottobre_F314731701000501',
      '2026-10-29':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-29-ottobre_F314731701000601',
      '2026-11-05':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-5-novembre_F314731701000701',
      '2026-11-12':'https://mediasetinfinity.mediaset.it/video/leiene/puntata-del-12-novembre_F314731701000801'
    }
  },
  {key:'le-iene-inside',aliases:['Le Iene presentano: Inside','Le Iene Presentano Inside','Le Iene Inside'],
    service:'Mediaset Infinity',
    programUrl:'https://mediasetinfinity.mediaset.it/programmi-tv/leienepresentanoinside_SE000000001856',
    archiveUrl:'https://www.iene.mediaset.it/speciali/le-iene-presentano-inside_1208435.shtml'},
  {key:'report',aliases:['Report'],service:'RaiPlay',
    programUrl:'https://www.raiplay.it/programmi/report',
    archiveUrl:'https://www.raiplay.it/programmi/report'},
  {key:'airport-security',aliases:['Airport Security','Airport Security: Colombia',
     'Airport Security: Europa','Airport Security: Spagna','Airport Security: Stati Uniti'],
    service:'discovery+', searchOnly:true,
    archiveUrl:'https://www.discoveryplus.com/it/it'}
]);
const OFFICIAL_ALLOWED_HOSTS=new Set([
  'mediasetinfinity.mediaset.it','www.iene.mediaset.it','www.raiplay.it',
  'raiplay.it','www.discoveryplus.com','discoveryplus.com',
  'www.la7.it','la7.it','www.tv8.it','tv8.it','pluto.tv','www.pluto.tv',
  'rakuten.tv','www.rakuten.tv','watch.plex.tv','www.arte.tv','arte.tv',
  'chili.com','www.chili.com','www.serially.it','serially.it',
  'filmzie.com','www.filmzie.com'
]);
function officialAllowedUrl(input) {
  try {
    const u=new URL(String(input||''));
    return u.protocol==='https:' && !u.username && !u.password && !u.port &&
      OFFICIAL_ALLOWED_HOSTS.has(u.hostname.toLowerCase()) && u.toString().length<1400
      ? u.toString():null;
  }catch {return null;}
}
function extraOfficialEntry(target,env) {
  if(!env.OFFICIAL_EXTRA_LINKS || !/^tt\d{6,12}$/.test(target.imdb))return null;
  try {
    const config=JSON.parse(env.OFFICIAL_EXTRA_LINKS);
    const entry=config?.[target.imdb];
    if(!entry || typeof entry!=='object' || Array.isArray(entry))return null;
    const programUrl=officialAllowedUrl(entry.programUrl);
    const episodes={};
    if(entry.episodeUrls && typeof entry.episodeUrls==='object'){
      for(const [key,value] of Object.entries(entry.episodeUrls).slice(0,160)){
        if(/^\d{4}-\d{2}-\d{2}$/.test(key) && officialAllowedUrl(value)) episodes[key]=value;
      }
    }
    if(!programUrl && !Object.keys(episodes).length)return null;
    return {key:'custom',imdb:target.imdb,aliases:target.aliases,
      service:'Sito ufficiale',programUrl,episodeUrls:episodes};
  } catch {return null;}
}
function matchingOfficialPrograms(target,env={}) {
  if(env.ENABLE_OFFICIAL_LINKS==='false')return [];
  if(target.type!=='series')return extraOfficialEntry(target,env)?[extraOfficialEntry(target,env)]:[];
  const normalized=new Set((target.aliases||[]).map(normal));
  const known=OFFICIAL_PROGRAMS.filter(entry=>
    (!entry.imdb || target.imdb===entry.imdb) && entry.aliases.some(alias=>normalized.has(normal(alias))));
  const extra=extraOfficialEntry(target,env);
  return extra?[...known,extra]:known;
}
/** Returns only hand-verified page URLs or clearly labelled archives. */
export function officialStreamsForTarget(target,env={}){
  const results=[];
  for(const entry of matchingOfficialPrograms(target,env)){
    const exact=target.airedDate && officialAllowedUrl(entry.episodeUrls?.[target.airedDate]);
    if(exact){
      results.push({
        name:entry.service==='Mediaset Infinity'?'Usa app Mediaset':`Usa app ${entry.service}`,
        description:`Puntata del ${target.airedDate}. Apri il video nell'app ufficiale ${entry.service}. Non è un torrent.`,
        externalUrl:exact,deepsearchExact:true
      });
    }else{
      const archive=officialAllowedUrl(entry.archiveUrl||entry.programUrl);
      if(!archive)continue;
      results.push({
        name:entry.service==='Mediaset Infinity'?'Cerca su Mediaset':`Cerca su ${entry.service}`,
        description:`${entry.searchOnly?'Disponibilità gratuita NON verificata.':'Link al catalogo, NON alla puntata specifica.'} ${target.airedDate?`Cerca la data ${target.airedDate}.`:''} Si apre nel browser, non nel player.`,
        externalUrl:archive
      });
    }
  }
  return results.slice(0,4);
}
/** Optional, *official* streaming availability lookup. The user must configure
 * WATCHMODE_API_KEY as a Worker Secret; do not put API keys in wrangler.toml or
 * the manifest. Source: https://api.watchmode.com/docs .
 * Only Italian FREE (including ad-supported) rows are accepted. Paid offers
 * are never relabelled as free. For TV series a title-page URL cannot prove
 * availability of a specific episode, hence it is explicitly NOT exact.
 * The Developer plan includes limited noncommercial monthly credits and
 * requires Watchmode attribution (included in every returned stream).
 */
export function parseFreeOfficialSources(raw,target){
  const sourceRows=Array.isArray(raw)?raw:[];
  const output=[];
  const seen=new Set();
  for(const row of sourceRows){
    if(!row || typeof row!=='object')continue;
    const kind=String(row.type||'').toLowerCase();
    const region=String(row.region||'').toUpperCase();
    if(!['free','ads','ad_supported'].includes(kind) || region!=='IT')continue;
    const official=officialAllowedUrl(row.web_url);
    if(!official)continue;
    const provider=String(row.name||'Piattaforma gratuita').trim().slice(0,80);
    const key=new URL(official).hostname.toLowerCase();
    if(seen.has(key))continue;
    seen.add(key);
    output.push({
      name:`📺 ${provider} | GRATIS (Italia)`,
      description:`Disponibilita gratuita ${kind==='free'?'':'con possibile pubblicita '}segnalata per l'Italia da Watchmode.com. ${target.type==='series'?'Verifica che anche la singola puntata sia disponibile.':'Apri la pagina ufficiale del titolo.'} Riproduzione sul servizio originale; nessun bypass DRM. Fonte: https://www.watchmode.com/`,
      externalUrl:official,
      deepsearchExact:target.type==='movie'
    });
  }
  return output.slice(0,12);
}
export async function lookupFreeOfficialSources(target,env={}){
  if(env.ENABLE_WATCHMODE==='false' || typeof env.WATCHMODE_API_KEY!=='string'
     || !/^[a-z0-9_-]{10,160}$/i.test(env.WATCHMODE_API_KEY))return [];
  if(!/^tt\d{6,12}$/.test(target.imdb||''))return [];
  const u=new URL(`https://api.watchmode.com/v1/title/${target.imdb}/sources/`);
  u.searchParams.set('apiKey',env.WATCHMODE_API_KEY);
  u.searchParams.set('regions','IT');
  try {return parseFreeOfficialSources(await getJSON(u.toString()),target);}
  catch{return [];}
}
function uniqueOfficialStreams(streams){
  const seen=new Set();const output=[];
  for(const stream of streams){
    if(!stream?.externalUrl || typeof stream.externalUrl!=='string')continue;
    const u=stream.externalUrl;
    if(seen.has(u))continue;
    seen.add(u);output.push(stream);
  }
  return output.slice(0,14);
}

const escapeHtml = value=>String(value??'').replace(/[&<>"']/g,ch=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const officialSearchLink=(provider,query)=>{
  const google=new URL('https://www.google.com/search');
  google.searchParams.set('q',`site:${provider.domain} ${String(query).slice(0,110)}`);
  return google.toString();
};
function officialSearchPage(query,env){
  const q=String(query||'').trim().slice(0,110);
  const normalQ=normal(q);
  const matches=q?OFFICIAL_PROGRAMS.filter(p=>p.aliases.some(a=>normal(a).includes(normalQ)||normalQ.includes(normal(a)))):OFFICIAL_PROGRAMS;
  const cards=matches.map(p=>{
    const href=officialAllowedUrl(p.programUrl||p.archiveUrl);
    const main=href?`<a class="btn" href="${escapeHtml(href)}" rel="noopener noreferrer" target="_blank">Apri ${escapeHtml(p.service)}</a>`:'';
    const episodes=Object.entries(p.episodeUrls||{}).sort((a,b)=>b[0].localeCompare(a[0])).slice(0,20)
      .map(([date,url])=>`<a href="${escapeHtml(url)}" rel="noopener noreferrer" target="_blank">Puntata ${escapeHtml(date)}</a>`).join('');
    return `<section><h2>${escapeHtml(p.aliases[0])}</h2><p>${escapeHtml(p.searchOnly?'Disponibilità gratuita non verificata':'Pagine ufficiali, accesso e disponibilità da verificare sul sito')}</p>${main}${episodes?`<details><summary>Puntate con link esatto verificato (${Object.keys(p.episodeUrls).length})</summary><div class="episodes">${episodes}</div></details>`:''}</section>`;
  }).join('');
  const providerGroups=[...new Set(OFFICIAL_PROVIDERS.map(p=>p.category))];
  const generic=providerGroups.map(group=>`<section><h3>${escapeHtml(group)}</h3>${OFFICIAL_PROVIDERS.filter(p=>p.category===group)
    .map(p=>`<a class="btn" target="_blank" rel="noopener noreferrer" href="${escapeHtml(q?officialSearchLink(p,q):'https://'+p.domain)}">${q?'Cerca su ':'Apri '}${escapeHtml(p.label)}</a>`).join('')}</section>`).join('');
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>DeepSearch · Fonti ufficiali</title>
  <style>body{font:16px system-ui,sans-serif;max-width:840px;margin:30px auto;padding:0 18px;background:#10151f;color:#ecf2fc}h1{font-size:27px}section{padding:16px 20px;margin:16px 0;border:1px solid #334256;border-radius:12px}a{color:#93c5fd}.btn{display:inline-block;padding:10px 12px;border:1px solid #628eca;border-radius:8px;margin:7px 5px 7px 0;text-decoration:none}input{padding:12px;border-radius:8px;width:min(100%,530px);font-size:16px}button{padding:13px;border-radius:8px;cursor:pointer}.episodes{display:flex;gap:12px;flex-wrap:wrap;padding-top:12px}footer{opacity:.8;margin:30px 0}</style></head>
  <body><h1>DeepSearch · Ricerca ufficiale</h1><p>Ricerca tra ${OFFICIAL_PROVIDERS.length} servizi e canali gratuiti italiani, compresi Mediaset Infinity, RaiPlay, DMAX, Real Time, NOVE, Pluto TV, Plex, Rakuten TV, ARTE e altri. I risultati generici sono <strong>ricerche</strong>, non video verificati. Nessun bypass DRM.</p>
  <form method="GET"><input name="q" value="${escapeHtml(q)}" maxlength="110" placeholder="Es. Le Iene 4 ottobre 2022"><button type="submit">Cerca</button></form>
  <h2>Ricerca sui siti ufficiali</h2><div>${generic}</div><h2>${q?'Programmi corrispondenti':'Collegamenti verificati'}</h2>
  ${cards||'<p>Nessun programma nella raccolta di link verificati. Usa la ricerca per trovare altre pagine ufficiali.</p>'}
  <footer>La presenza di un link non garantisce la disponibilità della singola puntata né la gratuità. I link di ricerca aprono Google con risultati limitati al sito ufficiale. I contenuti FREE di discovery+ sono differenti dal catalogo a pagamento; Mediaset Infinity e Rakuten TV possono richiedere un account. La verifica opzionale dei titoli è fornita da <a href="https://www.watchmode.com/" rel="noopener noreferrer" target="_blank">Watchmode.com</a>.</footer></body></html>`;
}

// Apply new track information even when the underlying search is still cached.
// Keep the cached response raw so stale community data can never mask a file check.
async function withTracks(streams,saved,status,queued,env,type,id,origin,reference) {
  let files=0,community=0;
  const enriched=streams.map(s=>{
    const hints=s.behaviorHints;
    if(hints?.deepSearchTrackSource==='file'){files++;return s;}
    const hit=saved.hits.get(s.infoHash);
    if(!hints||!hit||hit.fileIdx!==s.fileIdx||hit.until<=Date.now())return s;
    const {summary,origin}=hit;
    if(origin==='file')files++;else community++;
    const labels=trackLabels(summary,hints.indexer);
    const description=s.description.replace(/[\u{1F1E6}-\u{1F1FF}]/gu,'')
      .replace(/(\d+ seed · )[^\n]*$/,(_,prefix)=>prefix+labels.text+(origin==='community'?' · AIO Community':''));
    return {...s,description,behaviorHints:{...hints,filename:audioFilename(hints.filename,summary),
      indexer:labels.indexer,deepSearchTracks:summary,deepSearchTrackSource:origin}};
  });
  const results=checkedStreams(enriched,reference);
  const captions=await attachCaptions(results,env,type,id,origin).catch(()=>'unavailable');
  return json({streams:results},200,{'X-DeepSearch-Captions':captions,'Cache-Control':results.length?'private, max-age=30':'no-store',
    'X-DeepSearch-Tracks':files?'verified-'+files:status,'X-DeepSearch-Community':String(community),
    'X-DeepSearch-Background':queued?'queued':saved.state});
}

export default {
  async queue(batch,env) {
    for(const message of batch.messages){
      if(message.body?.kind==='it-captions')await processCaptions(message.body,env);
      else await processJob(message.body,env,getTarget,verifyRelease);
    }
  },
  async fetch(request, env={}, ctx={}) {
    const url=new URL(request.url);
    if(request.method==='OPTIONS') return json({},200,{'Access-Control-Allow-Methods':'GET,OPTIONS'});
    if(url.pathname.startsWith('/discovery/')) return discovery(request,env).catch(()=>json({},503,{'Cache-Control':'no-store'}));
    const asset=url.pathname.match(/^\/captions\/([a-f0-9-]{36})\.srt$/);
    if(asset&&['GET','HEAD'].includes(request.method))return serveSrt(request,env,asset[1]).catch(()=>new Response(null,{status:404}));
    if(request.method!=='GET') return json({error:'Method not allowed'},405);
    const token=String(env.DEEPSEARCH_TOKEN||'').trim() || String(env.ADDON_TOKEN||'').trim();
    // A secret path is mandatory: no public uncontrolled scanning endpoint.
    if(!token) return json({error:'ADDON_TOKEN not configured'},503);
    const routePrefix='/'+encodeURIComponent(token);
    if(!url.pathname.startsWith(routePrefix+'/')) return json({error:'Not found'},404);
    const path=url.pathname.slice(routePrefix.length);
    if(path.startsWith('/subtitles/')||path.startsWith('/caption-status/')){
      return await subtitleRoute(path,env,url.origin).catch(()=>json({subtitles:[]},200,{'Cache-Control':'no-store'}))||json({},404);
    }
    if(path==='/manifest.json') return json(manifest,200,{'Cache-Control':'public, max-age=3600'});
    if(path==='/health') return json({ok:true,version:manifest.version});
    if(path==='/sources') return json(sourceCatalog(env),200,{'Cache-Control':'no-store'});
    if(path==='/official' || path==='/official/search'){
      const page=officialSearchPage(url.searchParams.get('q')||'',env);
      return new Response(page,{status:200,headers:{'Content-Type':'text/html; charset=utf-8',
        'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'"}});
    }
    const officialRoute=path.match(/^\/official\/(movie|series)\/(tt\d{6,12}(?::\d+:\d+)?)\.json$/);
    if(officialRoute){
      try{
        const target=await getTarget(officialRoute[1],officialRoute[2],env);
        const sources=target?uniqueOfficialStreams([...await lookupFreeOfficialSources(target,env),...officialStreamsForTarget(target,env)]) : [];
        return json({streams:sources.map(({deepsearchExact,...stream})=>stream)},200,{'Cache-Control':'public, max-age=600'});
      }catch {return json({streams:[]},200,{'Cache-Control':'no-store'});}
    }
    const diagnostic=path.match(/^\/debug\/(movie|series)\/(tt\d{6,12}(?::\d+:\d+)?)\.json$/);
    if(diagnostic) {
      const result=await diagnose(diagnostic[1],diagnostic[2],env);
      return json(result,200,{'Cache-Control':'no-store'});
    }
    const match=path.replace(/%3a/ig,':').match(/^\/stream\/(movie|series)\/(tt\d{6,12}(?::\d+:\d+)?)\.json$/);
    if(!match) return json({error:'Not found'},404);
    try {
      const deadline=Date.now()+6500;
      const cache=typeof caches!=='undefined' && caches?.default;
      // Do not leak old external links from a response cached before a rollout.
      const cacheKey=new URL(request.url);
      cacheKey.searchParams.set('v',manifest.version);
      cacheKey.searchParams.set('it',env.ENABLE_ITALIAN_EXPANSION==='true'?'on':'off');
      cacheKey.searchParams.set('mode',env.OFFICIAL_IN_STREAMS==='false'?'internal':'mixed');
      cacheKey.searchParams.set('tracks',tracksEnabled(env)?'on':'off');
      const [hit,saved]=await Promise.all([cache?cache.match(cacheKey.href).catch(()=>null):null,
        loadTracks(env,match[1],match[2])]);
      if(hit){
        if(!background(env))return hit;
        const data=await hit.json();
        return withTracks(data.streams,saved,hit.headers.get('X-DeepSearch-Tracks')||'skipped',false,env,match[1],match[2],url.origin,data.reference);
      }
      const probe=beginInspection(env,deadline,saved.hits),report={};
      let streams;
      try{
        const target=await getTarget(match[1],match[2],env,deadline);
        streams=target ? await search(target,env,deadline,probe,report,saved.hits) : [];
      }finally{probe?.stop();}
      const res=json(background(env)?{streams,reference:report.reference}:{streams},200,{'Cache-Control':streams.length?'public, max-age=300':'no-store',
        'X-DeepSearch-Tracks':report.status??'skipped'});
      let queued=false;
      if(background(env)){
        const job=createJob(match[1],match[2],report.candidates,streams,saved);
        if(job){
          // A queue outage must not turn a successful search into a blank page.
          try{await env.TRACK_JOBS.send(job);queued=true;}catch{saved.state='queue-unavailable';}
        }
      }
      if(streams.length && cache && ctx.waitUntil && saved.state!=='queue-unavailable')
        ctx.waitUntil(cache.put(cacheKey.href,background(env)?res:res.clone()).catch(()=>{}));
      return background(env)?withTracks(streams,saved,report.status??'skipped',queued,env,match[1],match[2],url.origin,report.reference):res;
    } catch {
      // Do not expose secrets or upstream errors to users.
      return json({streams:[]},200,{'Cache-Control':'no-store'});
    }
  }
};
