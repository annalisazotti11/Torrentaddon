import {runtimeMinutes} from './runtime.mjs';

// Keep only confirmed public metadata in the current isolate, never a request,
// response, access key or a pending promise from another Worker invocation.
const confirmed=new Map();
const day=86400000;
const positiveInt=n=>Number.isSafeInteger(n)&&n>0;
function dateMs(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return;
  const ms=Date.parse(value+'T00:00:00Z');
  if(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,10)===value)return ms;
}

function customOrder(imdb,raw){
  if(!raw)return false;
  try{
    const list=typeof raw==='string'?JSON.parse(raw):raw;
    return Object.hasOwn(list,imdb);
  }catch{return true;}
}

// Lookup by external ID, then by aired-order episode number. Both responses
// must agree with the catalog. A local air date can differ from UTC by a day.
export async function episodeRuntime(target,env,deadline,readJSON){
  if(target?.type!=='series'||env?.ENABLE_TVMAZE!=='true'||
    (target.runtimeMinutes&&!target.runtimeAverage)||!Number.isFinite(deadline))return;
  const {imdb,season,episode,year,airedDate}=target;
  if(typeof imdb!=='string'||!/^tt\d{6,12}$/.test(imdb)||!positiveInt(season)||!positiveInt(episode)||
    imdb==='tt0887984'||customOrder(imdb,env.EPISODE_DATE_OVERRIDES))return;
  const aired=dateMs(airedDate);
  if(aired===undefined||(year!=null&&!/^\d{4}$/.test(String(year))))return;
  const key=[imdb,year,season,episode,airedDate].join(':');
  const now=Date.now();
  const end=Math.min(deadline,now+1800);
  if(end<=now)return;
  const cached=confirmed.get(key);
  if(cached?.until>now)return cached.minutes;
  if(end-now<100)return;

  const controller=new AbortController();
  const {signal}=controller;
  let timer;
  const timeout=new Promise(resolve=>{
    timer=setTimeout(()=>{controller.abort();resolve();},end-now);
  });
  function get(path){
    const timeoutMs=Math.floor(end-Date.now());
    if(signal.aborted||timeoutMs<100)return;
    return Promise.race([readJSON('https://api.tvmaze.com/'+path,{timeoutMs,signal}),timeout]);
  }
  try{
    const show=await get('lookup/shows?imdb='+imdb);
    if(!positiveInt(show?.id)||show.externals?.imdb!==imdb)return;
    if(year!=null&&(dateMs(show.premiered)===undefined||show.premiered.slice(0,4)!==String(year)))return;
    const ep=await get('shows/'+show.id+'/episodebynumber?season='+season+'&number='+episode);
    if(ep?.season!==season||ep.number!==episode)return;
    const airdate=dateMs(ep.airdate);
    if(airdate===undefined||Math.abs(airdate-aired)>day)return;
    const minutes=runtimeMinutes(ep.runtime);
    if(!minutes||signal.aborted||Date.now()>=end)return;
    confirmed.delete(key);
    if(confirmed.size>=256)confirmed.delete(confirmed.keys().next().value);
    confirmed.set(key,{minutes,until:Date.now()+day});
    return minutes;
  }catch{
    // Optional source. The caller retains the original reference on failure.
  }finally{clearTimeout(timer);}
}
