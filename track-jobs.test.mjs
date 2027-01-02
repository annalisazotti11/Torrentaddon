import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{sourceCatalog} from './index.mjs';
import {candidate,createJob,processJob,loadTracks} from './track-jobs.mjs';

const env={...Object.fromEntries(sourceCatalog().publicSources.map(x=>['ENABLE_'+x.name.toUpperCase(),'false'])),
  ENABLE_TRACK_PROBE:'true',TORBOX_SEARCH_API_KEY:'fake-tb-access',DEEPSEARCH_TOKEN:'test',
  ENABLE_KNABEN:'true',MAX_QUERIES:'1',ENABLE_TVMAZE:'false',OFFICIAL_IN_STREAMS:'false'};
const url='https://test.invalid/test/stream/series/tt1234567:1:1.json';
const video={id:0,short_name:'Test.Show.S01E01.MIX.mkv',size:9000000};
const hashes=Array.from({length:14},(_,n)=>(n+1).toString(16).repeat(40));
const items=hashes.map((hash,i)=>({id:i,hash,files:[video],download_present:true,download_finished:true}));
const link='https://edge.ceur.tb-cdn.st/test?token=fake-cdn-access';
const json=data=>Response.json({success:true,data});
function ebml(id,...parts){
  const data=Buffer.concat(parts.map(p=>Buffer.from(p)));
  return Buffer.concat([Buffer.from(id,'hex'),Buffer.of(128+data.length),data]);
}
const track=(type,lang)=>ebml('ae',ebml('83',[type]),ebml('86',type===2?'A_AAC':'S_TEXT/UTF8'),ebml('22b59c',lang));
const header=Buffer.concat([ebml('1a45dfa3',ebml('4282','matroska')),Buffer.from('18538067ff','hex'),
  ebml('1654ae6b',track(2,'ger'),track(17,'ita')),Buffer.alloc(65536)]).subarray(0,65536);

function fixture(t,pages=[items]){
  const calls=[],cache=new Map(),storage=new Map(),jobs=[],ctx={waitUntil:p=>p};
  const old=globalThis.caches;
  globalThis.caches={default:{async match(k){return cache.get(k)?.clone();},async put(k,r){cache.set(k,r);}}};
  t.after(()=>{if(old===undefined)delete globalThis.caches;else globalThis.caches=old;});
  const TRACK_CACHE={async get(k){return JSON.parse(storage.get(k)||'null');},async put(k,v){storage.set(k,v);}};
  const TRACK_JOBS={async send(job,opt){jobs.push([JSON.parse(JSON.stringify(job)),opt]);}};
  const config={...env,TRACK_CACHE,TRACK_JOBS};
  t.mock.method(globalThis,'fetch',async(input,opt={})=>{
    const u=new URL(input);
    calls.push(u);
    if(u.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{name:'Test Show'}});
    if(u.hostname==='api.knaben.org')return Response.json({hits:hashes.map(hash=>({hash,title:'Test.Show.S01E01.1080p.ITA.MULTI'}))});
    if(u.pathname.endsWith('/mylist'))return json(pages[Number(u.searchParams.get('offset'))/1000]||[]);
    if(u.pathname.endsWith('/requestdl'))return json(link);
    if(u.href===link)return new Response(header,{status:206,headers:{'content-range':'bytes 0-65535/9000000'}});
    throw new Error('unavailable');
  });
  const request=()=>worker.fetch(new Request(url),config,ctx);
  const run=async()=>worker.queue({messages:[{body:jobs.shift()[0]}]},config);
  return {calls,storage,config,jobs,request,run,cache};
}
test('foreground 2 + queued batches of 5 cover 14 copies and enrich an existing cache hit',async t=>{
  const {calls,storage,jobs,request,run,cache}=fixture(t);
  const first=await request();
  assert.equal(first.headers.get('x-deepsearch-background'),'queued');
  assert.equal((await first.json()).streams.filter(s=>s.behaviorHints.deepSearchTracks).length,2);
  assert.equal(jobs.length,1);
  assert.doesNotMatch(JSON.stringify(jobs),/fake-tb|fake-cdn|Test.Show|https:|short_name/);
  let count=0;
  while(jobs.length&&count++<10){
    await run();
    if(jobs.length)assert.equal(jobs[0][1].delaySeconds,5);
  }
  assert.equal(count,3);
  assert.equal(calls.filter(u=>u.href===link).length,14);
  assert.equal(storage.size,1);
  assert.doesNotMatch(JSON.stringify([...storage]),/fake-tb|fake-cdn|Test.Show|https:|tt1234567|short_name/);
  const n=calls.length;
  const second=await request();
  assert.equal(calls.length,n);
  assert.equal(second.headers.get('x-deepsearch-background'),'done/off');
  assert.equal(second.headers.get('x-deepsearch-tracks'),'verified-14');
  const {streams}=await second.json();
  assert.equal(streams.length,14);
  for(const s of streams){
    assert.equal(s.behaviorHints.deepSearchTrackSource,'file');
    assert.equal(s.behaviorHints.indexer,'Knaben · Sub IT');
    assert.doesNotMatch(s.behaviorHints.filename,/ITA|MULTI/);
    assert.match(s.description,/Audio DE · Sub IT 🇩🇪/);
  }
  cache.clear();
  assert.equal((await request()).headers.get('x-deepsearch-tracks'),'verified-14');
  assert.equal(calls.filter(u=>u.href===link).length,14);
  assert.equal(jobs.length,0);
});
test('a later page in a large library is processed without scanning unrelated files',async t=>{
  const padding=Array.from({length:1000},(_,i)=>({id:900+i,hash:(1000+i).toString(16).padStart(40,'0')}));
  const {calls,jobs,request,run}=fixture(t,[padding,[items[5]]]);
  await request();await run();
  assert.equal(jobs[0][0].offset,1000);
  await run();
  assert.equal(jobs.length,0);
  assert.equal(calls.filter(u=>u.href===link).length,1);
  assert.equal((await request()).headers.get('x-deepsearch-tracks'),'verified-1');
});
test('KV and Queue failure still returns streams and never exposes upstream errors',async t=>{
  const {config,request}=fixture(t,[[]]);
  const fail=async()=>{throw new Error('sensitive');};
  config.TRACK_CACHE.get=fail;
  config.TRACK_JOBS.send=fail;
  const r=await request();
  assert.equal(r.headers.get('x-deepsearch-background'),'queue-unavailable');
  const data=await r.json();
  assert.equal(data.streams.length,14);
  assert.doesNotMatch(JSON.stringify(data),/sensitive/);
});
test('public provenance is fixed by adapters, never taken from a private result',()=>{
  const pick=sources=>candidate({hash:hashes[0],sources:new Set(sources)}).public;
  assert.equal(pick(['TorBox Search','TSP Multi-Indexer','JSON: Knaben','Torznab: Knaben']),false);
  assert.equal(pick(['Knaben','JSON: Knaben']),true);
});
test('a file read supersedes a community report and an expired record is ignored',async t=>{
  const {config,storage}=fixture(t,[[items[1]]]);
  const row={hash:items[1].hash,public:true};
  const summary={audio:['it'],subtitles:[],forced:[],commentary:[]};
  const initial=[{...row,origin:'community',summary,until:Date.now()+10000},
    {...row,hash:hashes[4],origin:'file',summary,until:Date.now()-1}];
  const job=createJob('series','tt1234567:1:1',[row],[],{hits:new Map(),recent:[]});
  await processJob({...job,initial},config,async()=>({}),()=>true);
  const cached=await loadTracks(config,'series','tt1234567:1:1');
  assert.equal(cached.hits.size,1);
  assert.equal(cached.hits.get(row.hash).origin,'file');
  assert.deepEqual(cached.hits.get(row.hash).summary.audio,['de']);
  assert.ok(storage.size);
  assert.equal((await loadTracks(config,'series','tt1234567:1:2')).hits.size,0);
});
test('descriptive-only results round-trip through the queue and cache with strict language codes',async t=>{
  const {config,storage}=fixture(t,[[]]);
  const id='tt1234567:1:1',type='series';
  const rows=hashes.slice(0,5).map(hash=>({hash,public:false}));
  const codes=[['it'],'it',['Italiano'],[['it']],Array(129).fill('en')];
  const streams=rows.map(({hash},i)=>({infoHash:hash,behaviorHints:{
    deepSearchTrackSource:'file',
    deepSearchTracks:{audio:[],subtitles:[],forced:[],commentary:[],descriptive:codes[i]}
  }}));
  const job=createJob(type,id,rows,streams,{hits:new Map(),recent:[]});
  await processJob(job,config,async()=>({}),()=>true);
  const saved=await loadTracks(config,type,id);
  assert.equal(saved.hits.size,1);
  assert.deepEqual(saved.hits.get(rows[0].hash).summary,streams[0].behaviorHints.deepSearchTracks);
  assert.match([...storage.keys()][0],/^tracks-v4-[a-f0-9]{64}$/);
});
test('a pending v3 job reuses candidates but cannot restore its old audio classification',async t=>{
  const {config,storage,calls}=fixture(t,[[items[3]]]);
  const id='tt1234567:1:1',type='series',row={hash:items[3].hash};
  const summary={audio:['it'],subtitles:[],forced:[],commentary:[]};
  const initial=[{...row,origin:'file',summary,until:Date.now()+10000}];
  await processJob({id,type,rows:[row],initial,trackSchema:3},config,async()=>({}),()=>true);
  assert.equal(calls.filter(u=>u.href===link).length,1);
  assert.deepEqual((await loadTracks(config,type,id)).hits.get(row.hash).summary.audio,['de']);
  const [key]=storage.keys();
  storage.delete(key);
  storage.set(key.replace('tracks-v4-','tracks-v3-'),JSON.stringify({hits:initial}));
  assert.equal((await loadTracks(config,type,id)).hits.size,0);
});
test('community lookup failures leave available file tags intact',async t=>{
  const {config,request,run}=fixture(t,[[items[7]]]);
  config.ENABLE_COMMUNITY_TRACKS='true';
  await request();await run();
  const after=await request();
  assert.equal(after.headers.get('x-deepsearch-background'),'done/unavailable');
  assert.equal(after.headers.get('x-deepsearch-tracks'),'verified-1');
});
test('the 160th candidate survives both queue groups and the cached update',async t=>{
  const batch=Array.from({length:160},(_,i)=>({hash:(i+101).toString(16).padStart(40,'0'),public:true}));
  const last={...items[1],hash:batch[159].hash};
  const {config,jobs,run}=fixture(t,[[last]]);
  const job=createJob('series','tt1234567:1:1',batch,[],{hits:new Map(),recent:[]});
  assert.equal(job.rows.length,80);
  assert.equal(job.tail.length,80);
  await config.TRACK_JOBS.send(job);
  await run();
  assert.equal(jobs.length,1);
  assert.equal(jobs[0][0].rows.length,80);
  await run();
  const cached=await loadTracks(config,'series','tt1234567:1:1');
  assert.equal(cached.state,'done/off');
  assert.equal(cached.hits.get(last.hash).origin,'file');
  assert.equal(cached.recent.length,160);
  assert.equal(createJob('series','tt1234567:1:1',batch,[],cached),null);
  assert.equal(jobs.length,0);
});
