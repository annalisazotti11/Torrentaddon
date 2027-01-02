import test from 'node:test';
import assert from 'node:assert/strict';
import {indexedEpisodes} from './indexed-episodes.mjs';
import {verifyRelease,parseTorBoxSearchJSON,parseTSPJSON,search,aggregate,diagnose} from './index.mjs';
import {readFileSync} from 'node:fs';

const cfg=Object.fromEntries([...readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8')
  .matchAll(/^([A-Z_0-9]+)\s*=\s*"([^"]+)"/gm)].map(([,k,v])=>[k,v]));
const show={aliases:['North & South','North South','Nord e Sud'],year:2026,season:1,episode:1,type:'series',imdb:'tt9123456',runtimeMinutes:61};
const base={hash:'1'.repeat(40),title:'North.and.South.2026.S01.Complete.ITA',size:5e9,seeders:23,source:'Knaben'};
const first={name:'Nord.e.Sud.2026.S01E01.1080p.ITA.ENG.mkv',file_idx:'2',size:1241001001,duration_seconds:3689};
const next={...first,file_idx:4,name:'North.and.South.S01E02.1080p.ITA.mkv'};
const extract=(files,overrides={},target=show)=>indexedEpisodes({...base,...overrides},files,target,verifyRelease);
test('a series pack can return an exact indexed file, without the folder size or duration',()=>{
  const files=[next,first];
  const [a]=extract(files);
  assert.deepEqual([a.title,a.fileIdx,a.durationSeconds,a.size],[first.name,2,3689,first.size]);
  for(const rows of [parseTorBoxSearchJSON({data:[{...base,files}]},show),parseTSPJSON({torrents:[{...base,files}]},show)]){
    assert.equal(rows.length,1);assert.equal(rows[0].fileIdx,2);assert.equal(rows[0].durationSeconds,3689);
    assert.equal(aggregate(rows,show)[0].tags,'ITA?+ENG?');
  }
  assert.equal(aggregate([base],show).length,0);
});
test('never infer indices from table order, service file ids or conflicting fields',()=>{
  for(const change of [{file_idx:undefined,id:2},{file_idx:-1},{file_idx:'2.0'},{fileIndex:5},{size:0},{size:6e9},{size:undefined}]){
    assert.deepEqual(extract([{...first,...change}]),[]);
  }
  assert.deepEqual(extract([first,{...next,file_idx:2}]),[]);
  assert.deepEqual(extract([first,{...first,file_idx:4}]),[]);
  assert.deepEqual(extract([first,{...next,fileIndex:2}]),[]);
  assert.deepEqual(extract([first],{fileIdx:4}),[]);
  assert.deepEqual(extract([first],{movieId:'tt1000000'}),[]);
  assert.deepEqual(extract([first],{}, {...show,type:'movie'}),[]);
  assert.deepEqual(extract(Array(501).fill(first)),[]);
});
test('reject the old movie, ranges, conflicting year, wrong parent, mixed seasons and extras',()=>{
  for(const title of ['North and South 2001 S01','North and South 2026 S02','North and South S01E01',
       'North and South S01 S02','Other 2026 S01','North and South 2026','North and South Collection']){
    assert.deepEqual(extract([first],{title}),[],title);
  }
  for(const name of ['North.and.South.2001.S01E01.ITA.mkv','North.and.South.S01E02.ITA.mkv',
     'North.and.South.S01E01-02.ITA.mkv','North.and.South.S01E01.Sample.mkv','S01E01.mkv',
     'Other.S01E01.mkv','North.and.South.2001.mkv','North.and.South.S01E01.ITA.srt',
     'Extras/'+first.name,'Season 2/'+first.name,'../'+first.name,'North and South 2001/'+first.name]){
    assert.deepEqual(extract([{...first,name}]),[],name);
  }
});
test('neither a season label nor an Italian subtitle proves dubbed speech',()=>{
  const files=[{...first,name:'North.and.South.S01E01.ENG.Sub.ITA.mp4'}];
  assert.equal(aggregate(extract(files),show)[0].tags,'ENG?');
});
test('a measured 152-minute movie never beats a matching 61-minute first episode',async t=>{
  const single={...base,files:[{...first,name:'North.and.South.S01E01.4K.REMUX.ITA.mkv',file_idx:8,duration_seconds:9120},first,next]};
  t.mock.method(globalThis,'fetch',async input=>Response.json(new URL(input).hostname==='api.knaben.org'?{hits:[single]}:{}));
  const result=await search(show,cfg);
  assert.equal(result.length,1);
  assert.deepEqual([result[0].fileIdx,result[0].behaviorHints.duration],[2,3689]);
  single.files.shift();single.files[0].duration_seconds=9120;
  assert.equal((await search(show,cfg)).length,0);
});
test('an additional spelling unlocks an Italian episode with no extra provider calls',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input),term=url.searchParams.get('q');
    calls.push(url.hostname);
    if(url.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{name:'North & South',year:2026,type:'series',videos:[{season:1,episode:1,released:'2026-12-26'}]}});
    if(url.hostname==='torrents-csv.com'&&term==='North South S01E01 ITALIAN')
      return Response.json({torrents:[{name:first.name.replace('Nord.e.Sud','North.South'),infohash:base.hash,seeders:33}]});
    return Response.json({});
  });
  const a=await diagnose('series',show.imdb+':1:1',{...cfg,ENABLE_ITALIAN_EXPANSION:'false'});
  const b=await diagnose('series',show.imdb+':1:1',cfg);
  assert.equal(a.acceptedTotal,0);assert.equal(b.acceptedTotal,1);
  assert.equal(b.providers.filter(p=>p.source==='Torrents-CSV').length,2);
  assert.ok(b.providers.some(p=>p.query==='North & South S01E01'));
  assert.ok(b.providers.some(p=>p.query==='North South S01 ITA'));
  assert.ok(b.requestsScheduled<=44);
});
test('additional Italian hints can fill spare capacity, below verified IT and EN reserves',()=>{
  const data=Array.from({length:220},(_,i)=>({hash:(i+1).toString(16).padStart(40,'0'),
    title:'North and South S01E01 '+(i<90?'2160p REMUX FRA':i<130?'1080p ENG':'720p ITA')}));
  for(const order of [data,data.toReversed()]){
    const picked=aggregate(order,show,cfg);
    assert.equal(picked.filter(r=>r.tags==='ITA?').length,90);
    assert.equal(picked.filter(r=>r.tags==='ENG?').length,40);
    assert.equal(picked.length,160);
  }
});
