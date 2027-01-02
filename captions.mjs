import {englishSource,supportedCues} from './caption-source.mjs';
import {fileSeconds} from './runtime.mjs';
import {cueGroups,translateGroup,isItalian,repairCue} from './caption-translate.mjs';
import {renderSrt} from './caption-codec.mjs';

const day=86400, ttl=14*day, groupCount=12;
const active=env=>Boolean(env.ENABLE_AUTO_SUBS==='true'&&env.AI&&env.CAPTION_JOBS&&env.TRACK_CACHE);
const valid=(type,id)=>typeof id==='string'&&!/^tt0+(?=:|$)/.test(id)&&(
  type==='movie'?/^tt\d{7,10}$/.test(id):type==='series'&&/^tt\d{7,10}:(0|[1-9]\d{0,2}):[1-9]\d{0,4}$/.test(id));
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const keyFor=async(type,id)=>{
  const raw=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(type+'/'+id));
  // v1 did not validate the name of the episode inside subtitle archives.
  return 'it-v2-'+Array.from(new Uint8Array(raw),n=>n.toString(16).padStart(2,'0')).join('');
};
const save=(kv,key,value,expirationTtl)=>kv.put(key,JSON.stringify(value),{expirationTtl});
const stateOf=async(kv,key)=>kv.get(key,{type:'json',cacheTtl:30});
const json=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{
  'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':'no-store',...extra}});
const recent=new Map();

// A timestamp is not a runtime. Allow credits, late dialogue and PAL speedup.
// Ignore unknown lengths, never stretch lines to fit an incompatible edition.
function timeFits(seconds,lastMs){
  if(!fileSeconds(seconds)||!Number.isFinite(lastMs)||lastMs<=0)return true;
  const end=lastMs/1000;
  if(end>seconds+Math.max(120,seconds*0.08))return false;
  return seconds<300||end>=seconds*0.5;
}
const duration=s=>fileSeconds(s.behaviorHints?.deepSearchTracks?.durationSeconds);

async function requestTrack(type,id,env,origin,start,lengths=[]){
  if(!active(env)||!valid(type,id))return {state:'off'};
  try{
    const key=await keyFor(type,id);
    const info=await stateOf(env.TRACK_CACHE,key);
    if(info?.state==='ready'&&uuid.test(info.handle)){
      const sub={id:'it-auto-'+info.handle,lang:'ita',label:'Italiano · traduzione automatica EN → IT',
        url:origin+'/captions/'+info.handle+'.srt'};
      return {state:'ready',sub,lastMs:info.lastMs};
    }
    if(info)return {state:info.state};
    if(!start)return {state:'idle'};
    if(recent.get(key)>Date.now())return {state:'queued'};
    if(recent.size>=128)recent.delete(recent.keys().next().value);
    recent.set(key,Date.now()+90000);
    try{await env.CAPTION_JOBS.send({kind:'it-captions',type,id,...(lengths.length?{lengths}:{})});}
    catch{recent.delete(key);throw new Error('queue');}
    return {state:'queued'};
  }catch{return {state:'unavailable'};}
}

export async function attachCaptions(streams,env,type,id,origin){
  if(!active(env))return 'off';
  const audio=s=>s.behaviorHints?.deepSearchTracks?.audio||[];
  const sub=s=>s.behaviorHints?.deepSearchTracks?.subtitles||[];
  const hasIT=s=>audio(s).includes('it')||sub(s).includes('it');
  const playable=streams.filter(s=>s.infoHash&&s.behaviorHints?.deepSearchTrackSource==='file'&&
    audio(s).some(x=>x!=='und')&&!hasIT(s));
  if(!playable.length)return 'idle';
  // A stream search can trigger work only for a file already available, with
  // no known Italian alternative. Players may request a translation directly.
  const lengths=[...new Set(playable.map(duration).filter(Boolean))].slice(0,160);
  const info=await requestTrack(type,id,env,origin,!streams.some(hasIT),lengths);
  let matched=false;
  if(info.sub)for(const stream of playable){
    if(!timeFits(duration(stream),info.lastMs))continue;
    matched=true;
    if(stream.subtitles?.some(s=>s.id===info.sub.id))continue;
    stream.subtitles=[...(stream.subtitles||[]),info.sub];
    const hints=stream.behaviorHints;
    hints.indexer=(hints.indexer||'DeepSearch')+' · Sub IT IA';
    hints.deepSearchExternalIT='auto';
    stream.description+=' · Sub IT IA';
  }
  return info.sub&&!matched?'timing-mismatch':info.state;
}

// The public-facing URL is a random, short-lived, read-only SRT capability.
// It never contains the private path used for configuration or the worker API.
export async function serveSrt(req,env,handle){
  if(!active(env)||!uuid.test(handle))return new Response(null,{status:404});
  const body=await env.TRACK_CACHE.get('caption-srt-'+handle);
  if(!body)return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
  return new Response(req.method==='HEAD'?null:body,{headers:{
    'Access-Control-Allow-Origin':'*','Content-Type':'application/x-subrip; charset=utf-8',
    'Cache-Control':'private, max-age=900','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'",
    'Content-Disposition':'inline; filename="Italiano-Auto.srt"'}});
}

export async function subtitleRoute(path,env,origin){
  const m=path.match(/^\/(subtitles|caption-status)\/(movie|series)\/([^/]+?)(?:\/[^/]*)?\.json$/);
  if(!m)return null;
  let id;
  try{id=decodeURIComponent(m[3]);}catch{return json({subtitles:[]},400);}
  const type=m[2];
  if(!valid(type,id))return json({subtitles:[]},400);
  if(m[1]==='caption-status'){
    if(!active(env))return json({state:'off'});
    const info=await stateOf(env.TRACK_CACHE,await keyFor(type,id));
    const {state='idle',done,total,sourceCues,firstMs,lastMs,stage,pending}=info||{};
    return json({state,done,total,sourceCues,firstMs,lastMs,stage,pending});
  }
  const info=await requestTrack(type,id,env,origin,true);
  return json({subtitles:info.sub?[info.sub]:[]},200,{'X-DeepSearch-Captions':info.state});
}

// This queue has a single consumer. Keep each invocation below a bounded
// number of network calls and checkpoint only in the private KV namespace.
export async function processCaptions(job,env){
  const {type,id,step=0}=job;
  if(!active(env)||!valid(type,id)||!Number.isSafeInteger(step)||step<0||step>128)return;
  const key=await keyFor(type,id),kv=env.TRACK_CACHE;
  const previous=await stateOf(kv,key);
  if(previous?.state==='ready'||(!step&&previous))return;
  let stage='source',snapshot,total,sourceCues,done=0;
  try{
    if(step){
      if(!uuid.test(job.ticket))return;
      snapshot=await stateOf(kv,'caption-work-'+job.ticket);
      if(snapshot?.key?.startsWith('it-v1-'))return;
      if(!snapshot||snapshot.key!==key||snapshot.step!==step)throw new Error('checkpoint');
    }else{
      const lengths=Array.isArray(job.lengths)?job.lengths.slice(0,160).filter(fileSeconds):[];
      const acceptTimes=cues=>!lengths.length||lengths.some(n=>timeFits(n,cues.at(-1).end));
      const data=await englishSource(type,id,acceptTimes);
      if(data.state!=='available')return save(kv,key,{state:data.state},
        data.state==='italian'?day:data.state==='timing-mismatch'?180:3600);
      if(!supportedCues(data.cues))
        return save(kv,key,{state:'unsupported'},3600);
      const groups=cueGroups(data.cues);
      if(groups.length>120)return save(kv,key,{state:'unsupported'},3600);
      // One shared daily allowance for both profiles. No account or payment
      // changes, no automatic retries after the provider's daily limit.
      const today='captions-day-'+new Date().toISOString().slice(0,10);
      const started=Number(await kv.get(today)||0);
      const units=Math.ceil(groups.length/18);
      if(started+units>4)return save(kv,key,{state:'quota'},Math.max(90,day-Math.floor(Date.now()/1000)%day));
      await kv.put(today,String(started+units),{expirationTtl:day*2});
      snapshot={key,groups,times:data.cues.map(c=>[c.start,c.end]),translated:[],step:0,format:2};
    }
    const {groups,times,translated}=snapshot;
    total=groups.length;sourceCues=times.length;done=translated.length;
    stage='model';
    const fixes=snapshot.fixes||[];
    if(fixes.length&&!snapshot.format){
      // Resume legacy checkpoints without paying for completed lines twice.
      // Retry the missing dialogue only, in keyed batches, exactly once.
      snapshot.format=2;
      const pending=fixes.splice(0,fixes.length);
      for(let pos=0;pos<pending.length;pos+=144){
        const tasks=[];
        for(let i=pos;i<Math.min(pos+144,pending.length);i+=36){
          const batch=pending.slice(i,i+36);
          const lines=batch.map(([block,item])=>groups[block][item]);
          tasks.push(translateGroup(env.AI,lines,0,true).then(out=>{
            batch.forEach(([block,item],j)=>{
              if(out[j])translated[block][item]=out[j];else fixes.push([block,item]);
            });
          }));
        }
        await Promise.all(tasks);
      }
    }else if(fixes.length){
      stage='repair';
      const batch=fixes.splice(0,34);
      for(let n=0;n<batch.length;n+=5){
        await Promise.all(batch.slice(n,n+5).map(async([block,item])=>{
          translated[block][item]=await repairCue(env.AI,groups[block][item]);
        }));
      }
    }else{
      const end=Math.min(done+groupCount,total);
      for(let n=done;n<end;n+=4){
        const parts=await Promise.all(groups.slice(n,Math.min(end,n+4)).map(lines=>translateGroup(env.AI,lines,0,true)));
        for(const part of parts){
          part.forEach((value,i)=>{if(!value)fixes.push([translated.length,i]);});
          translated.push(part);
        }
        done=translated.length;
      }
    }
    snapshot.fixes=fixes;
    if(done<total||fixes.length){
      stage='checkpoint';
      const ticket=crypto.randomUUID();
      snapshot.step=step+1;
      await save(kv,'caption-work-'+ticket,snapshot,3600);
      await save(kv,key,{state:'translating',done,total,sourceCues,...(fixes.length?{stage:'repair',pending:fixes.length}:{})},1800);
      await env.CAPTION_JOBS.send({kind:'it-captions',type,id,step:step+1,ticket},{delaySeconds:2});
    }else{
      stage='validation';
      const lines=translated.flat();
      if(lines.length!==sourceCues||!isItalian(lines))throw new Error('language');
      const srt=renderSrt(times.map(([start,end],i)=>({start,end,text:lines[i]})));
      if((srt.match(/ --> /g)||[]).length!==sourceCues)throw new Error('lines');
      stage='storage';
      const handle=crypto.randomUUID();
      await kv.put('caption-srt-'+handle,srt,{expirationTtl:ttl+day});
      await save(kv,key,{state:'ready',done,total,sourceCues,handle,firstMs:times[0][0],lastMs:times.at(-1)[1]},ttl);
    }
    if(step)await kv.delete('caption-work-'+job.ticket).catch(()=>{});
  }catch(e){
    // Keep diagnostics actionable without retaining dialogue or raw API errors.
    if(e?.message==='checkpoint')throw new Error('checkpoint');
    if(e?.message==='incomplete')stage='alignment';
    else if(stage==='model'&&/rate limit|quota|neurons|429/i.test(e?.message))stage='quota';
    else if(stage==='model'&&/invalid|not found|unsupported|unknown model/i.test(e?.message))stage='model-config';
    await save(kv,key,{state:'failed',stage,total,done,sourceCues},180);
  }
}
