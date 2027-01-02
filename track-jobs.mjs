import {fileSeconds} from './runtime.mjs';
import {heldKeys} from './community-filter.mjs';
import {decodeCommunityPack} from './community-pack.mjs';
import {languageSummary,tracksEnabled,readBytes,selectFile,libraryPage,readReady} from './tracks.mjs';

const hour=3600000, group=5;
const publicSources=new Set(['Knaben','Bitsearch','EZTV','YTS','TheRarBg','Torlock','APIBay','Torrents-CSV',
  'TorrentProject','Nyaa','UIndex','Magnetz','BT4G RSS','BTDig','SolidTorrents','BitSearch Web','BitTorrented',
  'TheRarBg Search','LimeTorrents','1337x','TorrentDownloads','SubsPlease','EZTV Alternate','YTS Official']);
const validHash=h=>typeof h==='string'&&/^[a-f0-9]{40}$/.test(h);
const validIndex=i=>i===undefined||(Number.isSafeInteger(i)&&i>=0);
const validRow=r=>r&&validHash(r.hash)&&validIndex(r.fileIdx);
export const background=env=>Boolean(tracksEnabled(env)&&env.TRACK_CACHE&&env.TRACK_JOBS);
export function candidate({hash,fileIdx,sources}){
  return {hash,...(fileIdx!==undefined?{fileIdx}:{}),public:[...sources].some(s=>publicSources.has(s))};
}
// v3 can miss regional language tags or retain an obsolete audio role for 30 days.
// Recheck on demand without touching the old keys or any unrelated KV data.
const trackSchema=4;
const fields=['audio','subtitles','forced','commentary'];
const validCodes=a=>Array.isArray(a)&&a.length<=128&&a.every(c=>typeof c==='string'&&/^[a-z]{2,3}$/.test(c));
function validSummary(s) {
  return s&&fields.every(k=>validCodes(s[k]))&&
    (s.descriptive===undefined||validCodes(s.descriptive))&&
    (s.durationSeconds===undefined||!!fileSeconds(s.durationSeconds))&&
    (fields.some(k=>s[k].length)||!!s.descriptive?.length||!!fileSeconds(s.durationSeconds));
}
function merge(map,items){
  for(const item of items||[]){
    if(!validRow(item)||!['community','file'].includes(item.origin)||!validSummary(item.summary)||
        !(item.until>Date.now()))continue;
    const old=map.get(item.hash);
    if(old&&old.fileIdx===item.fileIdx&&(old.origin==='file'&&item.origin!=='file'||
        old.origin===item.origin&&old.until>=item.until))continue;
    map.set(item.hash,item);
  }
  return map;
}
function record({hash,fileIdx},summary,origin){
  return {hash,...(fileIdx!==undefined?{fileIdx}:{}),summary,origin,until:Date.now()+(origin==='file'?720:6)*hour};
}
async function storageKey(type,id){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(type+'/'+id));
  return 'tracks-v'+trackSchema+'-'+Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
export async function loadTracks(env,type,id){
  const empty={hits:new Map(),state:'cold',recent:[]};
  if(!background(env))return empty;
  try{
    const data=await env.TRACK_CACHE.get(await storageKey(type,id),{type:'json',cacheTtl:30});
    if(!data||!Array.isArray(data.hits))return empty;
    const state=/^(?:done|partial|working)\/(?:off|ok|unavailable|empty)$/.test(data.state)?data.state:'cold';
    return {hits:merge(new Map(),data.hits),state,
      recent:data.time>Date.now()-900000&&Array.isArray(data.recent)?data.recent:[]};
  }catch{return empty;}
}
export function createJob(type,id,candidates,streams,saved){
  const rows=candidates?.filter(validRow).slice(0,160);
  if(!rows?.length)return null;
  const initial=streams.filter(s=>s.behaviorHints?.deepSearchTrackSource==='file')
    .map(s=>record({hash:s.infoHash,fileIdx:s.fileIdx},s.behaviorHints.deepSearchTracks,'file'));
  const complete=rows.every(r=>{
    const old=saved.hits.get(r.hash);
    return old?.origin==='file'&&old.fileIdx===r.fileIdx||saved.recent.includes(r.hash);
  });
  if(complete&&!initial.length)return null;
  return {type,id,rows:rows.slice(0,80),tail:rows.slice(80),initial,trackSchema};
}

// Only consider public indexer hashes that passed the local membership check.
// No TorBox identifier, filename, URL, IMDb id, or user credential goes on the wire.
export async function community(rows,match,signal,filter=heldKeys){
  const eligible=new Map(rows.filter(r=>validRow(r)&&r.public===true).map(r=>['btih:'+r.hash,r]));
  if(!eligible.size)return [];
  const keys=[...new Set(await filter([...eligible.keys()],signal))].filter(k=>eligible.has(k));
  if(!keys.length)return [];
  const requested=new Set(keys);
  const res=await fetch('https://community.aiostreams.org/v1/media-info/lookup',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({keys}),signal,redirect:'manual'});
  if(!res.ok){await res.body?.cancel();throw new Error('lookup');}
  const data=JSON.parse(new TextDecoder().decode(await readBytes(res,8*1024*1024)));
  if(!Array.isArray(data?.packs)||data.packs.length>100)throw new Error('lookup');
  const results=new Map(),seen=new Set();
  for(const pack of data.packs){
    if(!Array.isArray(pack?.keys))continue;
    const matches=pack.keys.filter(k=>requested.has(k));
    if(!matches.length)continue;
    const files=decodeCommunityPack(pack.pack);
    if(!files)continue;
    const videos=files.filter(f=>/\.(?:mkv|mp4|webm|m4v|avi|ts|mov)$/i.test(f.name)&&
      !/(?:^|[\W_])(?:sample|trailer|extras?|preview|bonus|featurette)(?:[\W_]|$)/i.test(f.name));
    const exact=videos.filter(f=>match(f.name.split(/[\\/]/).at(-1)));
    if(exact.length!==1)continue;
    const summary=languageSummary(exact[0].tracks,exact[0].durationSeconds);
    if(!validSummary(summary))continue;
    for(const k of matches){
      if(seen.has(k)){results.delete(k);continue;}
      seen.add(k);
      const row=eligible.get(k);
      // A file-table position in a community pack need not be a torrent file index.
      if(row.fileIdx!==undefined&&(files.length!==1||row.fileIdx!==0))continue;
      results.set(k,record(row,summary,'community'));
    }
  }
  return [...results.values()];
}

export async function processJob(job,env,getTarget,verifyRelease){
  if(!background(env)||!['movie','series'].includes(job?.type)||!/^tt\d{6,12}(?::\d{1,4}:\d{1,5})?$/.test(job.id)||
     !Array.isArray(job.rows)||!job.rows.length||job.rows.length>80||!job.rows.every(validRow))return;
  const {type,id,rows,offset=0,tail=[]}=job;
  if(!Array.isArray(tail)||tail.length>80||!tail.every(validRow))return;
  if(!Number.isSafeInteger(offset)||offset<0||offset%1000!==0)return;
  const [saved,target]=await Promise.all([loadTracks(env,type,id),getTarget(type,id,env)]);
  if(!target)throw new Error('metadata unavailable');
  const match=title=>verifyRelease({title},target,env.REQUIRE_YEAR!=='false');
  // An older queued task can still supply candidates, never stale audio roles.
  const hits=job.trackSchema===trackSchema?merge(saved.hits,job.initial):saved.hits;
  const known=r=>{const h=hits.get(r.hash);return h?.fileIdx===r.fileIdx?h?.origin:null;};
  const missing=rows.filter(r=>known(r)!=='file');
  const remote=missing.filter(r=>r.public&&known(r)!=='community');
  let state=job.communityState||'off',partial=!!job.partial;
  const control=new AbortController(),timer=setTimeout(()=>control.abort(),25000);
  let next=[];
  try{
    const list=missing.length?libraryPage(env,offset,control.signal).catch(()=>null):Promise.resolve([]);
    if(!job.communityState&&remote.length&&env.ENABLE_COMMUNITY_TRACKS==='true'){
      try{
        const found=await community(remote,match,control.signal);
        merge(hits,found);state=found.length?'ok':'empty';
      }catch{state='unavailable';}
    }
    const items=await list;
    if(!Array.isArray(items))partial=true;
    const catalog=new Map((Array.isArray(items)?items:[]).filter(t=>t?.hash).map(t=>[String(t.hash).toLowerCase(),t]));
    const work=[],remaining=[],unseen=[];
    for(const row of missing){
      const t=catalog.get(row.hash);
      if(!t){if(items?.length===1000)unseen.push(row);continue;}
      const item=selectFile(t,row,match);
      if(!item)continue;
      if(work.length<group)work.push({item,row});else remaining.push(row);
    }
    for(let i=0;i<work.length;i+=2){
      await Promise.all(work.slice(i,i+2).map(async({item,row})=>{
        try{
          const summary=await readReady(env,item,control.signal);
          if(!validSummary(summary))throw new Error('tracks');
          merge(hits,[record(row,summary,'file')]);
        }catch{partial=true;}
      }));
    }
    // Read more library pages only when this one was full and hashes are still missing.
    // Stop safely if a provider ignores its offset and keeps returning the same page.
    const marker=items?.length===1000?String(items[0]?.hash).toLowerCase():'';
    if(remaining.length)next=[remaining.concat(unseen),offset,job.previous];
    else if(unseen.length&&validHash(marker)&&marker!==job.previous)next=[unseen,offset+1000,marker];
    else if(unseen.length)partial=true;
  }finally{clearTimeout(timer);}
  const recent=job.recent||rows.concat(tail).map(r=>r.hash);
  // A second public lookup has its own request and CPU budget. Keep the two
  // groups sequential so writes to this title cannot race each other.
  const more=!!(next.length||tail.length);
  const overall=job.firstState==='unavailable'||state==='unavailable'?'unavailable':
    job.firstState==='ok'||state==='ok'?'ok':job.firstState==='empty'||state==='empty'?'empty':'off';
  const records=[...hits.values()].sort((a,b)=>Number(recent.includes(b.hash))-Number(recent.includes(a.hash))||b.until-a.until).slice(0,160);
  const update={time:Date.now(),state:(more?'working':partial?'partial':'done')+'/'+overall,
    recent:more||partial||overall==='unavailable'?[]:recent,hits:records};
  if(next.length){
    const [todo,start,previous]=next;
    await env.TRACK_JOBS.send({type,id,rows:todo,initial:records,trackSchema,offset:start,previous,
      recent,communityState:state,firstState:job.firstState,tail,partial},{delaySeconds:5});
  }else if(tail.length){
    await env.TRACK_JOBS.send({type,id,rows:tail,initial:records,trackSchema,recent,
      firstState:state,partial},{delaySeconds:5});
  }
  await env.TRACK_CACHE.put(await storageKey(type,id),JSON.stringify(update),{expirationTtl:records.length?2592000:900});
}
