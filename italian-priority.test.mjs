import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {diagnose, aggregate, search, parseTorBoxSearchJSON,parseTSPJSON} from './index.mjs';
const target={type:'series',aliases:['Test Show'],season:1,episode:1,year:2026,runtimeMinutes:62};
const row=(id,label,rest={})=>({hash:id.toString(16).padStart(40,'0'),title:'Test Show S01E01 '+label,seeders:2,...rest});
const record=(r,audio,more={})=>({fileIdx:r.fileIdx,origin:'file',until:Date.now()+60000,
  summary:{audio,subtitles:[],forced:[],commentary:[],...more}});
const config=Object.fromEntries([...readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8')
  .matchAll(/^([A-Z_0-9]+)\s*=\s*"([^"]+)"/gm)].map(([,k,v])=>[k,v]));
const liveLike={...config,TORBOX_SEARCH_API_KEY:'synthetic',TSP_API_KEY:'synthetic'};
test('prioritize a verified Italian file only after checking its own duration',()=>{
  const a=row(1,'2160p REMUX FRA',{fileIdx:0}),b=row(1,'1080p',{fileIdx:1});
  for(const rows of [[a,b],[b,a]]){
    const select=(rec)=>aggregate(rows,target,{},new Map([[a.hash,rec]]))[0].fileIdx;
    assert.equal(select(record(b,['it'],{durationSeconds:3689})),1);
    assert.equal(select(record(b,['it'],{durationSeconds:9120})),0);
    assert.equal(select(record(b,['it'],{durationSeconds:115})),0);
    assert.equal(select(record(b,['und'],{subtitles:['it']})),0);
    assert.equal(select({...record(b,['it']),until:0}),0);
    assert.equal(select({...record(b,['it']),fileIdx:3}),0);
  }
});
test('a crowded list keeps all 90 verified Italian files and the English reserve',()=>{
  const other=Array.from({length:160},(_,i)=>row(1+i,'2160p REMUX FRA'));
  const its=Array.from({length:90},(_,i)=>row(200+i,'1080p'));
  const eng=Array.from({length:40},(_,i)=>row(500+i,'1080p ENG'));
  const rows=[...other,...its,...eng];
  const known=new Map(its.map(r=>[r.hash,record(r,['it'])]));
  for(const order of [rows,rows.toReversed()]){
    const pick=aggregate(order,target,config,known);
    assert.equal(pick.length,160);
    assert.equal(pick.filter(r=>known.has(r.hash)).length,90);
    assert.equal(pick.filter(r=>r.tags.includes('ENG?')).length,40);
  }
});
test('file indices from both search formats keep sibling files separate',()=>{
  const a=row(8,'2160p REMUX ITA',{file_idx:'0',duration_seconds:9120});
  const b=row(8,'1080p ITA',{fileIdx:1,duration_seconds:3689});
  for(const rows of [parseTorBoxSearchJSON({data:{torrents:[a,b]}}),parseTSPJSON({torrents:[a,b]})]){
    assert.deepEqual(rows.map(x=>x.fileIdx),[0,1]);
    assert.deepEqual(aggregate(rows,target).map(x=>x.fileIdx),[1]);
  }
});
test('the installed profile gets localized lookups with no TMDB key, preserving the IMDb and episode checks',async t=>{
  const id='tt13918446';
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{id,type:'series',name:'Harry Potter',year:2026,
      videos:[{season:1,episode:1,released:'2026-12-26',runtime:'61 min'},{season:1,episode:2,released:'2026-12-26'}]}});
    if(url.hostname==='api.tspsearch.dev'&&url.searchParams.get('q')==='Harry Potter e la pietra filosofale S01E01')
      return Response.json({torrents:['2026 S01E01 AudioITA','2001 S01E01 ITA','S01E02 ITA','S01E01 Trailer'].map((s,i)=>({
        title:'Harry Potter e la pietra filosofale '+s,hash:String(i+1).repeat(40)
      }))});
    return Response.json({});
  });
  const result=await diagnose('series',id+':1:1',liveLike);
  assert.ok(result.requestsScheduled<=44);
  assert.ok(result.providers.some(p=>p.query==='Harry Potter S01E01'));
  assert.ok(result.providers.some(p=>p.source==='TSP Multi-Indexer'&&p.received===4&&p.accepted===1));
  assert.equal(result.acceptedTotal,1);
});
test('an international title keeps both the original and the ITA query without increasing the number of TSP requests',async t=>{
  t.mock.method(globalThis,'fetch',async input=>new URL(input).hostname==='v3-cinemeta.strem.io'?
    Response.json({meta:{type:'series',name:'Test Show',year:2026,videos:[{season:1,episode:1,released:'2026-12-26'}]}}):Response.json({}));
  const result=await diagnose('series','tt9999991:1:1',liveLike);
  assert.deepEqual(result.providers.filter(p=>p.source==='TSP Multi-Indexer').map(p=>p.query),
    ['Test Show S01E01','Test Show S01E01 ITA']);
  assert.ok(result.providers.some(p=>p.query.includes('26.12.2026')));
});
test('a combined name does not override the measured track or the subtitle role',async t=>{
  const hits=[row(10,'2160p AudioITA'),row(11,'1080p ENGITA')];
  t.mock.method(globalThis,'fetch',async input=>new URL(input).hostname==='api.knaben.org'?Response.json({hits}):Response.json({}));
  const probe={add(){},async finish(){return {results:new Map(hits.map(r=>[r.hash,
      record(r,['en'],{subtitles:['it']})]))}}};
  const found=await search(target,config,Date.now()+2500,probe);
  assert.equal(found.length,2);
  for(const f of found)assert.doesNotMatch(f.behaviorHints.filename,/ita/i);
});
