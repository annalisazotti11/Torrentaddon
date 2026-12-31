import test from 'node:test';
import assert from 'node:assert/strict';
import {episodeRuntime} from './episode-runtime.mjs';

const env={ENABLE_TVMAZE:'true'};
const base={type:'series',imdb:'tt1234567',season:2,episode:3,year:2022,airedDate:'2024-03-01'};
const show={id:123,premiered:'2022-01-01',externals:{imdb:base.imdb}};
const ep={season:2,number:3,airdate:'2024-03-01',runtime:52};
const end=()=>Date.now()+5000;
const mock=(a,b)=>async url=>url.includes('/lookup/')?a:b;

test('TVmaze confirms the exact episode without changing the catalog or sending any keys',async()=>{
  const target=Object.freeze({...base,runtimeMinutes:40,runtimeAverage:true});
  const calls=[];
  const read=async(url,options)=>{
    calls.push({url,options});
    return calls.length===1?show:{...ep,airdate:'2024-02-29'};
  };
  assert.equal(await episodeRuntime(target,{...env,TMDB_API_KEY:'unused'},end(),read),52);
  assert.deepEqual(calls.map(x=>x.url),[
    'https://api.tvmaze.com/lookup/shows?imdb=tt1234567',
    'https://api.tvmaze.com/shows/123/episodebynumber?season=2&number=3'
  ]);
  for(const {options} of calls){
    assert.deepEqual(Object.keys(options).sort(),['signal','timeoutMs']);
    assert.ok(options.timeoutMs>0&&options.timeoutMs<=1800);
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].options.signal,calls[1].options.signal);
  assert.ok(calls[1].options.timeoutMs<=calls[0].options.timeoutMs);
  assert.equal(await episodeRuntime(base,env,end(),read),52);
  assert.equal(calls.length,2);
  assert.equal(await episodeRuntime({...base,year:1999},env,end(),mock(show,ep)),undefined);
  assert.equal(await episodeRuntime({...base,airedDate:'2024-03-03'},env,end(),mock(show,ep)),undefined);
});

test('skip movies, specials, exact times, overrides, missing dates and exhausted budgets even with a cache hit',async()=>{
  let calls=0;
  const read=async()=>{calls++;return show;};
  for(const change of [{type:'movie'},{runtimeMinutes:45},{season:0},{episode:0},{season:1.5},
    {airedDate:null},{airedDate:'2024-02-30'},{imdb:'tt0887984'},{imdb:'tt1234567&extra=1'}])
    assert.equal(await episodeRuntime({...base,...change},env,end(),read),undefined);
  for(const config of [{},{ENABLE_TVMAZE:'false'},{...env,EPISODE_DATE_OVERRIDES:'{"tt1234567":{"1:1":"2020-12-01"}}'}])
    assert.equal(await episodeRuntime(base,config,end(),read),undefined);
  assert.equal(await episodeRuntime(base,env,Date.now()-1,read),undefined);
  assert.equal(await episodeRuntime({...base,episode:9},env,Date.now()+10,read),undefined);
  assert.equal(calls,0);
});

test('do not cache mismatched IDs, years, season/episode, invalid dates, unknown runtimes or errors',async()=>{
  const target={...base,imdb:'tt2345678'};
  const valid={...show,externals:{imdb:target.imdb}};
  for(const change of [{id:0},{id:'12/34'},{externals:{}},{externals:{imdb:base.imdb}},
    {premiered:'1999-01-01'},{premiered:null}])
    assert.equal(await episodeRuntime(target,env,end(),mock({...valid,...change},ep)),undefined);
  for(const change of [{season:1},{number:4},{airdate:null},{airdate:'2024-02-30'},
    {airdate:'2024-03-03'},{airdate:'2024-02-28'},{runtime:null},{runtime:0},{runtime:1500}])
    assert.equal(await episodeRuntime(target,env,end(),mock(valid,{...ep,...change})),undefined);
  assert.equal(await episodeRuntime(target,env,end(),async()=>{throw Error('offline');}),undefined);
  assert.equal(await episodeRuntime(target,env,end(),mock(valid,{...ep,airdate:'2024-03-02',runtime:'49 min'})),49);
  assert.equal(await episodeRuntime({...target,year:undefined},env,end(),mock({...valid,premiered:null},ep)),52);
});

test('a provider ignoring cancellation cannot keep an episode lookup open past the shared budget',async()=>{
  let signal;
  const read=(url,options)=>{
    signal=options.signal;
    return url.includes('/lookup/')?show:new Promise(()=>{});
  };
  assert.equal(await episodeRuntime({...base,episode:4},env,Date.now()+200,read),undefined);
  assert.ok(signal.aborted);
});
