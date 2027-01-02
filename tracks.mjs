import {fileSeconds,isSupplement} from './runtime.mjs';
import {parseMatroskaTracks} from './matroska.mjs';
import {locateMoov,parseMp4Tracks,parseMp4Sparse} from './mp4.mjs';

// TorBox only. The client cannot supply a URL or select a library item by ID.
// Never return temporary links, API responses, track names, or exception messages.
const api='https://api.torbox.app/v1/api/torrents/';
const cdn=/^(?:[a-z0-9-]+\.)+(?:tb-cdn\.(?:cx|io|pw|sh|st|to|earth)|torbox\.app)$/i;
const isId=n=>Number.isSafeInteger(n)&&n>=0;
const video=/\.(?:mkv|webm|mp4|m4v|mov)$/i;
const baseName=f=>String(f?.short_name||f?.name||'').split(/[\\/]/).at(-1);
const videoFile=f=>video.test(baseName(f)) && !/(?:^|[\W_])(?:sample|trailer|extras?|preview|bonus|featurette)(?:[\W_]|$)/i.test(f.name||baseName(f));
const langCodes={
  it:'it',ita:'it',italian:'it',italiano:'it',en:'en',eng:'en',english:'en',inglese:'en',
  ger:'de',deu:'de',de:'de',fra:'fr',fre:'fr',fr:'fr',
  spa:'es',es:'es',por:'pt',pt:'pt',jpn:'ja',ja:'ja',kor:'ko',ko:'ko',zho:'zh',chi:'zh',
  zh:'zh',rus:'ru',ru:'ru',ukr:'uk',uk:'uk',ara:'ar',ar:'ar',hin:'hi',hi:'hi',pol:'pl',
  pl:'pl',dut:'nl',nld:'nl',nl:'nl',tur:'tr',tr:'tr',swe:'sv',sv:'sv',
  dan:'da',da:'da',nor:'no',no:'no',fin:'fi',fi:'fi',ell:'el',gre:'el',el:'el',
  ces:'cs',cze:'cs',cs:'cs',hun:'hu',hu:'hu',rum:'ro',ron:'ro',ro:'ro'
};
const flags={it:'🇮🇹',en:'🇬🇧',de:'🇩🇪',fr:'🇫🇷',es:'🇪🇸',pt:'🇵🇹',ja:'🇯🇵',ko:'🇰🇷',zh:'🇨🇳',ru:'🇷🇺',uk:'🇺🇦',ar:'🇸🇦',hi:'🇮🇳',pl:'🇵🇱',nl:'🇳🇱',tr:'🇹🇷',sv:'🇸🇪',da:'🇩🇰',no:'🇳🇴',fi:'🇫🇮',el:'🇬🇷',cs:'🇨🇿',hu:'🇭🇺',ro:'🇷🇴'};
const commentaryTitle=/\b(?:commentary|commentaries|comment[oi]|commentaire[s]?|kommentar|audio ?comment(?:s|[oi]|ary)|comentarios?)\b/i;
const descriptiveTitle=/\b(?:audio ?(?:descriptions?|described|descriptive|descrizion[ei]|descritt[oa]|descrittiv[oa])|descrizione audio|described (?:audio|video)|descriptive audio|visually impaired|non vedenti|ipovedenti|DVS)\b/i;
// In Italian, a lower-case "ad" amid ordinary words is also a preposition.
const descriptionAbbreviation=/\bAD\b|\bad[)\]]?$|[(\[]ad[)\]]/;
const partialTitle=/\b(?:forced|forzat[ioae]|signs?\s*(?:&|and|\+|\/)\s*songs?|(?:signs?|songs?|cartelli) only|solo (?:cartelli|scritte|canzoni)|(?:cartelli|scritte) (?:e|&) canzoni)\b/i;
export function languageSummary(tracks,duration=tracks?.durationSeconds) {
  if (!Array.isArray(tracks)) return null;
  const audio=new Set(), subtitles=new Set(), forced=new Set(), commentary=new Set(), descriptive=new Set();
  for(const t of tracks){
    if(!t||t.disabled||t.enabled===false||t.external||t.is_external||t.isExternal)continue;
    // A name can qualify a track (commentary, signs only), never supply its language.
    const raw=String(t.language||'und').trim().toLowerCase().split(/[-_]/)[0];
    const code=Object.hasOwn(langCodes,raw)?langCodes[raw]:/^[a-z]{2,3}$/.test(raw)?raw:'und';
    // An MP4 user label can hide a role that is only present in the handler.
    const names=[t.name,t.handlerName].filter(Boolean).map(n=>String(n).replace(/[._\s-]+/g,' ').trim());
    const isCommentary=t.commentary||names.some(n=>commentaryTitle.test(n));
    if(t.type==='subtitle'){
      if(isCommentary)continue;
      const partial=t.forced||names.some(n=>partialTitle.test(n.replace(/\b(?:non|not) (?:forced|forzat[ioae])\b/gi,'')));
      (partial?forced:subtitles).add(code);
    }else if(t.type==='audio'){
      if(isCommentary)commentary.add(code);
      else if(t.visualImpaired||names.some(n=>descriptiveTitle.test(n)||descriptionAbbreviation.test(n)))descriptive.add(code);
      else audio.add(code);
    }
  }
  return {audio:[...audio],subtitles:[...subtitles],forced:[...forced],commentary:[...commentary],
    ...(descriptive.size?{descriptive:[...descriptive]}:{}),
    ...(fileSeconds(duration)?{durationSeconds:duration}:{})};
}
// Do not turn a subtitle into a dub. AIOStreams' Custom parser imports flags
// as AUDIO only. The indexer label lets the SEL filter recognise non-forced subs.
export function trackLabels(summary,source) {
  const {audio,subtitles,forced,commentary=[],descriptive=[]}=summary;
  const codes=a=>a.map(c=>c.toUpperCase()).join('/');
  const parts=['Audio '+(codes(audio)||'—')];
  if(subtitles.length)parts.push('Sub '+codes(subtitles));
  if(forced.length)parts.push('Forced '+codes(forced));
  if(descriptive.length)parts.push('AD '+codes(descriptive));
  if(commentary.length)parts.push('Commento '+codes(commentary));
  const indexer=[source||'DeepSearch'];
  for(const code of ['it','en'])if(subtitles.includes(code))indexer.push('Sub '+code.toUpperCase());
  return {text:(parts.join(' · ')+' '+audio.map(c=>flags[c]).filter(Boolean).join('')).trim(),
    indexer:indexer.join(' · ')};
}

function keyFor(env) {
  return env.ENABLE_TRACK_PROBE==='true' ? String(env.TORBOX_TRACKS_API_KEY||env.TORBOX_SEARCH_API_KEY||'').trim() : '';
}
export const tracksEnabled=env=>Boolean(keyFor(env));

class ProbeError extends Error {}
function fail(code) { throw new ProbeError(code); }
export async function readBytes(res,cap) {
  if(!res.body || Number(res.headers.get('content-length'))>cap){
    await res.body?.cancel(); fail('length');
  }
  const reader=res.body.getReader(), chunks=[];
  let total=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>cap){await reader.cancel();fail('length');}
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  if(chunks.length===1)return chunks[0];
  const bytes=new Uint8Array(total);
  let pos=0;
  for(const chunk of chunks){bytes.set(chunk,pos);pos+=chunk.byteLength;}
  return bytes;
}
async function torbox(path,key,signal,params) {
  const url=new URL(api+path);
  for(const [k,v] of Object.entries(params))url.searchParams.set(k,String(v));
  const headers={Accept:'application/json'};
  // TorBox requestdl requires the token in a query parameter. Never follow
  // a redirect from either API endpoint and never propagate the token to a CDN.
  if(path==='requestdl')url.searchParams.set('token',key);
  else headers.Authorization='Bearer '+key;
  const res=await fetch(url.href,{headers,signal,redirect:'manual',cache:'no-store'});
  if(!res.ok){await res.body?.cancel();fail(path+'-'+res.status);}
  const raw=await readBytes(res,path==='mylist'?10*1024*1024:16384);
  const payload=JSON.parse(new TextDecoder().decode(raw));
  if(payload.success===false||!payload.data)fail(path+'-unavailable');
  return payload.data;
}
async function range(url,start,amount,size,signal) {
  const end=Math.min(start+amount,size)-1;
  if(!isId(start)||end<start||end-start>=1048576)fail('range-invalid');
  const res=await fetch(url,{headers:{Range:'bytes='+start+'-'+end,'Accept-Encoding':'identity'},
    signal,redirect:'manual',cache:'no-store'});
  const expected='bytes '+start+'-'+end+'/'+size;
  if(res.status!==206||res.headers.get('content-range')?.toLowerCase()!==expected){
    await res.body?.cancel();fail('range-'+res.status);
  }
  const bytes=await readBytes(res,end-start+1);
  if(bytes.length!==end-start+1)fail('range-short');
  return bytes;
}
export async function inspectFile(item,key,signal) {
  const {id,file}=item;
  if(!isId(id)||!isId(file.id)||!isId(file.size)||file.size<1||!videoFile(file))fail('file');
  const link=await torbox('requestdl',key,signal,{torrent_id:id,file_id:file.id,redirect:false});
  if(typeof link!=='string')fail('link');
  const url=new URL(link);
  if(url.protocol!=='https:'||url.port||url.username||url.password||!cdn.test(url.hostname))fail('cdn');
  const head=await range(url.href,0,65536,file.size,signal);
  let rows;
  if(/\.(mkv|webm)$/i.test(baseName(file))){
    rows=parseMatroskaTracks(head);
    if(!rows&&file.size>head.length&&head[0]===0x1a&&head[1]===0x45&&head[2]===0xdf&&head[3]===0xa3){
      const rest=await range(url.href,head.length,196608,file.size,signal);
      const full=new Uint8Array(head.length+rest.length);
      full.set(head);full.set(rest,head.length);
      rows=parseMatroskaTracks(full);
    }
  }else{
    const hit=locateMoov(head,file.size);
    if(hit && hit.size!==null && hit.size<=262144){
      if(hit.size!==null&&hit.offset+hit.size<=head.length)rows=parseMp4Tracks(head);
      else rows=parseMp4Tracks(await range(url.href,hit.offset,hit.size,file.size,signal));
    }else if(hit){
      rows=await parseMp4Sparse(head,file.size,(offset,amount)=>range(url.href,offset,amount,file.size,signal));
    }
  }
  if(!rows)fail('metadata');
  return languageSummary(rows);
}

export function selectFile(torrent,entry,match) {
  if(!isId(torrent.id)||torrent.download_present!==true||torrent.download_finished!==true||
    !Array.isArray(torrent.files)||torrent.files.length>2500||
    String(torrent.hash).toLowerCase()!==entry.hash.toLowerCase())return null;
  const videos=torrent.files.filter(f=>f&&isId(f.id)&&isId(f.size)&&f.size&&videoFile(f));
  const exact=videos.filter(f=>match(baseName(f)));
  // Two versions of an episode can share the same title. Only an explicit,
  // unique file index can disambiguate them. Never fall back to another file.
  const selected=entry.fileIdx===undefined?exact:exact.filter(f=>f.id===entry.fileIdx);
  if(selected.length!==1)return null;
  const file=selected[0];
  if(torrent.files.some(f=>f!==file&&f?.id===file.id))return null;
  return {id:torrent.id,file,multi:videos.length>1,...(exact.length>1&&{indexedOnly:true})};
}

// Use the same episode grammar on the indexed release and on the actual file.
// Preserve match offsets for date and episode-range checks in the caller.
export function episodeCodes(text, movie=false){
  const standard=[...text.matchAll(/\bS(\d{1,2})[ .-]*(?:E|EP|EPISODE|EPISODIO)[ .-]*(\d{1,3})(?=\b|E\d)/gi)];
  const local=[...text.matchAll(/\b(?:stagione|season)[ .-]*(\d{1,3})[ .-]*(?:puntata|episodio|episode|ep)[ .-]*(\d{1,3})\b/gi)];
  const alt=[...text.matchAll(/\b(\d{1,2})x(\d{1,3})\b/gi)];
  // In a movie suffix, short ratios and encoding labels are ambiguous.
  const numbered=movie?alt.filter(m=>m[2].length>1&&!/^26[456]$/.test(m[2])):alt;
  return [...standard,...local,...numbered].sort((a,b)=>a.index-b.index);
}

// An index may label a torrent as the full film while its only actual file
// is a trailer or an older release. An ambiguous pack is not evidence.
export function selectionConflict(torrent,row,target){
  if(!target||!torrent?.download_present||!torrent.download_finished||
    !Array.isArray(torrent.files)||torrent.files.length>2500||
    String(torrent.hash).toLowerCase()!==row.hash.toLowerCase())return false;
  const videos=torrent.files.filter(f=>f&&/\.(?:mkv|mp4|webm|m4v|avi|ts|mov)$/i.test(baseName(f)));
  const selected=row.fileIdx===undefined?videos:videos.filter(f=>f.id===row.fileIdx);
  if(!selected.length)return false;
  const normalize=value=>String(value).replace(/[._\s-]+/g,' ').trim().toLowerCase();
  const aliases=target.aliases.map(normalize).filter(Boolean).sort((a,b)=>b.length-a.length);
  const check=(part,folder=false,path='')=>{
    const raw=normalize(part);
    const name=raw.replace(/^(?:\[[^\]]{1,60}\]\s*){1,3}/,'');
    const prefix=aliases.find(a=>name.startsWith(a+' '));
    const suffix=prefix?name.slice(prefix.length).trim():name;
    if(!folder&&isSupplement(suffix))return true;
    if(target.type==='series'){
      const code=episodeCodes(suffix)[0];
      if(!folder&&code&&target.imdb!=='tt0887984'&&
        (+code[1]!==target.season||+code[2]!==target.episode))return true;
      // Check the release year, never a historic year in an episode title.
      // An older film can have a longer subtitle than the catalog alias.
      const before=code?suffix.slice(0,code.index):suffix;
      const release=prefix&&before.match(/\b((?:19|20)\d{2})\b/)?.[1];
      return !!(release&&target.year&&+release<target.year);
    }
    if(target.type!=='movie')return false;
    const tags=raw.slice(0,raw.length-name.length);
    if(episodeCodes(tags+' '+suffix,true).length)return true;
    if(!target.year)return false;
    const year=prefix&&suffix.match(/^[ (\[]*((?:19|20)\d{2})\b/)?.[1];
    if(year)return +year!==target.year;
    // A different film may be named "(2002) Other Title.mkv". Only treat
    // a leading, bracketed year as evidence when it is unambiguous. Numeric
    // titles, restorations and mixed dates (including the path) are weak hints.
    const leading=raw.match(/^(?:\(((?:19|20)\d{2})\)|\[((?:19|20)\d{2})\]) (?=\S)/);
    if(!leading)return false;
    const stamp=leading[1]||leading[2];
    if(+stamp===target.year||aliases.some(a=>a.includes(stamp)))return false;
    const context=raw+' '+normalize(path);
    if(/\b(?:restaurat[oa]|restauro|restored|restoration|remaster(?:ed)?|anniversary|reissue)\b/.test(context))return false;
    return !(context.match(/\b(?:19|20)\d{2}\b/g)||[]).some(y=>y!==stamp);
  };
  return selected.every(f=>check(baseName(f),false,f.name)||(target.type==='series'&&
    String(f.name||'').split(/[\\/]/).slice(-3,-1).some(part=>check(part,true))));
}

// Only non-sensitive language codes and timing are memoized. A hash lookup is performed
// against the current account's completed files before consulting this map.
const memo=new Map();
function remember(id,value) {
  if(memo.size>=256)memo.delete(memo.keys().next().value);
  memo.set(id,{value,until:Date.now()+86400000});
}

export function libraryPage(env,offset,signal) {
  const key=keyFor(env);
  if(!key||!isId(offset))fail('disabled');
  return torbox('mylist',key,signal,{limit:1000,offset});
}
export function readReady(env,item,signal){
  const key=keyFor(env);
  if(!key)fail('disabled');
  return inspectFile(item,key,signal);
}

export function beginInspection(env,deadline,saved) {
  const key=keyFor(env);
  if(!key||deadline<=Date.now())return null;
  const controller=new AbortController();
  const {signal}=controller;
  const results=new Map(), pending=new Map(), started=new Set();
  let ready,closed=false,state='pending',attempts=0;
  const limit=Math.min(4,Math.max(1,Math.floor(+env.TRACK_FOREGROUND_CHECKS||2)));
  const jobs=[];
  function error(e){
    if(!closed)state=e instanceof ProbeError?e.message:signal.aborted?'timeout':'unavailable';
  }
  function consider(row,match) {
    if(closed||signal.aborted||!row?.hash||typeof row.hash!=='string')return;
    const hash=row.hash.toLowerCase();
    if(started.has(hash)||!/^[a-f0-9]{40}$/.test(hash))return;
    const previous=saved?.get(hash);
    if(previous?.origin==='file'&&previous.fileIdx===row.fileIdx&&previous.until>Date.now())return;
    if(!ready){
      // An unindexed report or a mismatched sibling cannot erase an exact
      // match while the library list is still loading.
      const id=hash+':'+(row.fileIdx??'');
      if(pending.size<4096&&(!pending.has(id)||!match(pending.get(id).title)))pending.set(id,row);
      return;
    }
    const t=ready.get(hash);
    if(!t||!match(row.title))return;
    const item=selectFile(t,row,match);
    if(!item){if(state==='ready')state='unavailable-file';return;}
    const cacheId=[hash,item.file.id,item.file.size].join(':');
    const cached=memo.get(cacheId);
    const save=summary=>results.set(hash,{summary,fileId:item.file.id,multi:item.multi,
      ...(item.indexedOnly&&{indexedOnly:true})});
    if(cached?.until>Date.now()){
      started.add(hash);save(cached.value);return;
    }
    if(attempts>=limit)return;
    started.add(hash);attempts++;
    jobs.push(inspectFile(item,key,signal).then(summary=>{
      if(!closed){remember(cacheId,summary);save(summary);}
    }).catch(error));
  }
  let check;
  const catalog=torbox('mylist',key,signal,{limit:1000,offset:0}).then(list=>{
    if(closed||signal.aborted)return;
    if(!Array.isArray(list))fail('mylist-invalid');
    ready=new Map();
    for(const t of list)if(t?.hash)ready.set(String(t.hash).toLowerCase(),t);
    state='ready';
    for(const row of pending.values())consider(row,check);
    pending.clear();
  }).catch(error);
  const stop=()=>{closed=true;controller.abort();pending.clear();ready?.clear();};
  return {
    add(rows,match){
      check=match;
      for(const row of rows||[])consider(row,match);
    },
    async finish(rows=[],target){
      let timer;
      const time=Math.max(0,deadline-Date.now());
      if(time && (pending.size||jobs.length)){
        const complete=catalog.then(()=>Promise.allSettled(jobs));
        await Promise.race([complete,new Promise(resolve=>{timer=setTimeout(resolve,Math.min(time,2500));})]);
        clearTimeout(timer);
      }
      const conflicts=new Set(),conflictRows=new Set();
      if(ready)for(const row of rows)if(selectionConflict(ready.get(row.hash),row,target)){
        conflicts.add(row.hash);
        conflictRows.add(row);
      }
      // One mismatched index need not invalidate a different file of the same torrent.
      if(conflicts.size)for(const row of rows)if(!conflictRows.has(row))conflicts.delete(row.hash);
      stop();
      return {results,conflicts,conflictRows,status:results.size?'verified-'+results.size:attempts&&state==='ready'?'timeout':state};
    },stop
  };
}
