import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from './index.mjs';

// Exercise the real 6.5s stream path with a virtual clock and no network.
const disabled=Object.fromEntries([...readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8')
  .matchAll(/^(ENABLE_[A-Z_0-9]+)\s*=/gm)].map(([,k])=>[k,'false']));
const env={...disabled,ENABLE_CAULDRON_IT:'false',ENABLE_KNABEN:'true',ENABLE_TVMAZE:'true',
  DEEPSEARCH_TOKEN:'test',TMDB_API_KEY:'synthetic',OFFICIAL_IN_STREAMS:'false',MAX_QUERIES:'6'};
const catalog={meta:{id:'tt1234567',name:'Blue River',type:'series',releaseInfo:'2021'}};
const localized={tv_results:[{id:12,name:'Fiume blu'}]};
const hang=()=>new Promise(()=>{});
const tick=async(t,ms=0)=>{t.mock.timers.tick(ms);await new Promise(setImmediate);};
function run(t,respond){
  const paths=[],queries=[];
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.UTC(2026,0,1)});
  t.mock.method(globalThis,'fetch',async(input,opts)=>{
    const u=new URL(input);
    if(u.hostname==='api.knaben.org'){
      const q=u.searchParams.get('q');
      queries.push(q);
      const hits=q==='Fiume blu S01E02'?[
        {hash:'a'.repeat(40),title:'Fiume blu S01E02 ITA'},
        {hash:'b'.repeat(40),title:'Fiume blu S01E03 ITA'},
        {hash:'c'.repeat(40),title:'Fiume blu 2001 ITA'},
        {hash:'d'.repeat(40),title:'Titolo sbagliato S01E02 ITA'}
      ]:[];
      return Response.json({hits});
    }
    paths.push(u.pathname);
    return respond(u.pathname,opts.signal);
  });
  const result=worker.fetch(new Request('https://example.test/test/stream/series/tt1234567:1:2.json'),env)
    .then(r=>r.json()).then(b=>b.streams.map(s=>s.infoHash));
  return {paths,queries,result};
}

test('Italian title survives a stalled TVmaze and stalled TMDB alias body within a single optional budget',async t=>{
  const signals=[];
  const {paths,queries,result}=run(t,(path,signal)=>{
    if(path.includes('/meta/'))return Response.json(catalog);
    if(path.includes('/find/'))return Response.json(localized);
    signals.push(signal);
    return path.includes('/alternative_titles')?{ok:true,json:hang}:hang();
  });
  await tick(t);
  assert.equal(paths.length,4);
  assert.equal(signals.length,2);
  assert.equal(queries.length,0);
  await tick(t,1500);
  assert.ok(signals.every(s=>s.aborted));
  assert.ok(queries.includes('Fiume blu S01E02'));
  assert.deepEqual(await result,['a'.repeat(40)]);
  assert.equal(paths.length,4);
});

test('slow catalog shortens the optional wait to leave at least three seconds for sources',async t=>{
  const {queries,result}=run(t,path=>{
    if(path.includes('/meta/'))return new Promise(resolve=>setTimeout(()=>resolve(Response.json(catalog)),3200));
    if(path.includes('/find/'))return Response.json(localized);
    return hang();
  });
  await tick(t);
  await tick(t,3200);
  assert.equal(queries.length,0);
  await tick(t,300);
  assert.ok(queries.includes('Fiume blu S01E02'));
  assert.deepEqual(await result,['a'.repeat(40)]);
});

test('failed alias response keeps the verified translation and rejects another episode date',async t=>{
  const {queries,paths,result}=run(t,path=>{
    if(path.includes('/meta/'))return Response.json(catalog);
    if(path.includes('/find/'))return Response.json(localized);
    if(path.includes('/lookup/'))return Response.json({id:9,externals:{imdb:'tt1234567'}});
    if(path.includes('/episodebynumber'))return Response.json({season:1,number:3,airdate:'2022-05-01',runtime:5});
    throw new Error('alias unavailable');
  });
  assert.deepEqual(await result,['a'.repeat(40)]);
  assert.ok(!queries.some(q=>q.includes('01.05.2022')));
  assert.equal(paths.length,5);
});

test('verified episode date does not cause a second lookup when translations arrive first',async t=>{
  const {paths,queries,result}=run(t,path=>{
    if(path.includes('/meta/'))return Response.json(catalog);
    if(path.includes('/find/'))return Response.json(localized);
    if(path.includes('/lookup/'))return Response.json({id:9,externals:{imdb:'tt1234567'}});
    if(path.includes('/episodebynumber'))return new Promise(resolve=>setTimeout(()=>resolve(
      Response.json({season:1,number:2,airdate:'2022-05-01',runtime:50})),120));
    return Response.json({results:[]});
  });
  await tick(t);
  await tick(t,120);
  assert.deepEqual(await result,['a'.repeat(40)]);
  assert.ok(queries.includes('Blue River 01.05.2022'));
  assert.equal(paths.length,5);
  assert.ok(!paths.some(p=>p.includes('/season/')));
});

for(const invalid of ['unresponsive','different IMDb ID','wrong type']){
  test('no optional request or source lookup if catalog is '+invalid,async t=>{
    const {paths,queries,result}=run(t,()=>invalid==='unresponsive'?hang():
      Response.json({meta:{...catalog.meta,...(invalid==='wrong type'?{type:'movie'}:{id:'tt9999999'})}}));
    await tick(t);
    await tick(t,4500);
    assert.deepEqual(await result,[]);
    assert.equal(paths.length,1);
    assert.equal(queries.length,0);
  });
}
