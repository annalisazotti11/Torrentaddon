import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,search} from './index.mjs';

const episode={type:'series',aliases:['Test Show'],season:1,episode:1,runtimeMinutes:47};
const env={MAX_QUERIES:'1',ENABLE_KNABEN:'true',ENABLE_CAULDRON_IT:'false',OFFICIAL_IN_STREAMS:'false',
  ...Object.fromEntries(['EZTV','YTS','TORLOCK','APIBAY','TORRENTSCSV','TORRENTPROJECT','NYAA',
    'UINDEX','MAGNETZ','BT4G','RARBG','RARBG_SEARCH','BITTORRENTED','LIMETORRENTS','BTDIG','SOLIDTORRENTS']
    .map(id=>['ENABLE_'+id,'false']))};
const item=(id,label,props={})=>({hash:id.toString(16).padStart(40,'0'),title:'Test Show S01E01 '+label,seeders:5,source:'Test',...props});
const feature=item(1,'2160p REMUX ENG',{fileIdx:0,durationSeconds:152*60,size:9e9});
const pilot=item(1,'1080p ITA',{fileIdx:1,durationSeconds:47*60,size:2e9,source:'Other'});
const generic=item(1,'2160p REMUX DV ITA ENG',{durationSeconds:48*60});
const hashes=rows=>rows.map(r=>r.hash);
const summary=(seconds,audio=['it'])=>({durationSeconds:seconds,audio,subtitles:[],forced:[],commentary:[]});

test('one torrent, two explicit indices: a 152 minute feature cannot eliminate the correct episode',async t=>{
  const hits=[feature,pilot,generic],calls=[];
  t.mock.method(globalThis,'fetch',async url=>{calls.push(new URL(url).hostname);return Response.json({hits});});
  for(let i=0;i<2;i++){
    const streams=await search(episode,env);
    assert.deepEqual(streams.map(s=>[s.fileIdx,s.behaviorHints.filename,s.behaviorHints.duration,s.behaviorHints.folderSize]),
      [[pilot.fileIdx,pilot.title,pilot.durationSeconds,pilot.size]]);
    hits.reverse();
  }
  assert.deepEqual(calls,['api.knaben.org','api.knaben.org']);
});

test('a late exact episode runtime replaces a weak series average before choosing an index',async t=>{
  const target={...episode,year:2024,imdb:'tt1248301',airedDate:'2024-01-02',runtimeMinutes:75,runtimeAverage:true};
  const calls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    calls.push(url.hostname);
    if(url.pathname.startsWith('/lookup/'))return Response.json({id:42,premiered:'2024-01-02',externals:{imdb:target.imdb}});
    if(url.pathname.endsWith('/episodebynumber'))return Response.json({season:1,number:1,airdate:target.airedDate,runtime:47});
    return Response.json({hits:[feature,pilot]});
  });
  const result=await search(target,{...env,ENABLE_TVMAZE:'true'});
  assert.deepEqual(result.map(s=>s.fileIdx),[pilot.fileIdx]);
  assert.deepEqual(calls.sort(),['api.knaben.org','api.tvmaze.com','api.tvmaze.com']);
});

test('file timing takes precedence over provider timing, and only for the matching index',async t=>{
  const hits=[{...feature,durationSeconds:47*60},pilot];
  t.mock.method(globalThis,'fetch',async()=>Response.json({hits}));
  const probe={add(){},async finish(){return {results:new Map([[feature.hash,{multi:true,fileId:0,summary:summary(152*60,['en'])}]])}}};
  const [picked]=await search(episode,env,Date.now()+2000,probe);
  assert.equal(picked?.fileIdx,1);
  assert.equal(picked.behaviorHints.deepSearchTracks,undefined);
  assert.equal(picked.behaviorHints.duration,47*60);
  const saved=new Map([[feature.hash,{fileIdx:0,until:Date.now()+5000,summary:summary(152*60)}]]);
  assert.equal(aggregate(hits,episode,env,saved)[0].fileIdx,1);
  saved.get(feature.hash).fileIdx=9;
  assert.equal(aggregate(hits,episode,env,saved)[0].fileIdx,0);
  saved.get(feature.hash).fileIdx=0;
  saved.get(feature.hash).until=0;
  assert.equal(aggregate(hits,episode,env,saved)[0].fileIdx,0);
});

test('a library name conflict excludes only that index, with no additional playback requests',async t=>{
  const calls=[];
  const files=[{id:0,short_name:'Test.Show.S01E02.avi',size:9e9},{id:1,short_name:'Test.Show.S01E01.avi',size:2e9}];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    calls.push(url.hostname);
    if(url.pathname.endsWith('/mylist'))return Response.json({success:true,data:[
      {id:8,hash:feature.hash,download_finished:true,download_present:true,files}
    ]});
    return Response.json({hits:[{...feature,durationSeconds:47*60},generic,pilot]});
  });
  const answer=await search(episode,{...env,ENABLE_TRACK_PROBE:'true',TORBOX_TRACKS_API_KEY:'test'});
  assert.deepEqual(answer.map(s=>s.fileIdx),[1]);
  assert.deepEqual(calls.sort(),['api.knaben.org','api.torbox.app']);
});

test('if every indexed runtime conflicts, an unindexed report still cannot rescue this torrent',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json({hits:[feature,generic,{...pilot,durationSeconds:120}]}));
  assert.deepEqual(await search(episode,env),[]);
  assert.equal(aggregate([feature,pilot],{...episode,runtimeMinutes:undefined})[0].fileIdx,0);
  assert.equal(aggregate([feature,{...pilot,durationSeconds:undefined}],episode)[0].fileIdx,1);
});

const first=item(11,'1080p WEB-DL HEVC ITA',{durationSeconds:2820,size:1512345601});
const second={...first,hash:item(12,'').hash,source:'Elsewhere',seeders:4};
const other=item(13,'720p AVC ITA',{durationSeconds:2821,size:1234123400});
const pick=(rows,known)=>hashes(aggregate(rows,episode,{RESULT_LIMIT:2},known));
test('equivalent copies can yield a limited slot to a different edition, never disappear when there is room',()=>{
  const rows=[first,second,other];
  assert.deepEqual(pick(rows),hashes([first,other]));
  assert.deepEqual(pick([first,second]),hashes([first,second]));
  assert.deepEqual(hashes(aggregate(rows,episode,{RESULT_LIMIT:3})),hashes(rows));
  for(const change of [{size:0},{size:second.size+1},{durationSeconds:undefined},{durationSeconds:2821}]){
    assert.deepEqual(pick([first,{...second,...change},other]),hashes([first,second]));
  }
});

test('preserve distinct known audio, subtitles and stronger language evidence',()=>{
  const rows=[first,second,other];
  const known=new Map(rows.map(r=>[r.hash,{until:Date.now()+10000,summary:summary(r.durationSeconds)}]));
  assert.deepEqual(pick(rows,known),hashes([first,other]));
  known.get(second.hash).summary.subtitles=['it'];
  assert.deepEqual(pick(rows,known),hashes([first,second]));
  known.get(second.hash).summary=summary(2820,['it','en']);
  assert.deepEqual(pick(rows,known),hashes([first,second]));
});

test('differentiating copies never trades an Italian source for an unrelated language',()=>{
  const foreign=item(14,'720p AVC FRA',{durationSeconds:2821,size:1234123400});
  assert.deepEqual(pick([first,second,foreign]),hashes([first,second]));
  const known=new Map([first,second].map(r=>[r.hash,{until:Date.now()+10000,summary:summary(r.durationSeconds)}]));
  assert.deepEqual(pick([first,second,other],known),hashes([first,second]));
});
