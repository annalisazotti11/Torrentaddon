import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{aggregate,titleVariants,verifyRelease,search,hashFrom} from './index.mjs';
const movie={type:'movie',year:2021,aliases:titleVariants('Example VI','movie',2021)};
const row=(id,label,opts={})=>({hash:id.toString(16).padStart(40,'0'),source:'A',seeders:4,title:'Example 6 2021 '+label,...opts});
test('alternate numbering still requires the correct movie and year',()=>{
 assert.ok(verifyRelease(row(1,'ITA'),movie));
 assert.equal(verifyRelease({title:'Example 5 2021'},movie),null);
 assert.equal(verifyRelease({title:'Example 6 2020'},movie),null);
 assert.deepEqual(titleVariants('Example VI','series',2021),['Example VI']);
});
test('ampersands allow Italian and punctuation variants, not different episodes',()=>{
 const target={aliases:titleVariants('Blue & Green','series'),season:1,episode:3,type:'series'};
 for(const title of ['Blue e Green S01E03','Blue.Green.1x03','Blue and Green S01 E03'])
   assert.ok(verifyRelease({title},target));
 assert.equal(verifyRelease({title:'Blue e Green S01E02'},target),null);
});
test('deduplicate but preserve provenance and known file index zero',()=>{
 const [v,...rest]=aggregate([row(15,'1080p ITA',{fileIdx:0,size:555}),row(15,'2160p ITA',{source:'B',seeders:7,hash:row(15,'').hash.toUpperCase()})],movie);
 assert.equal(rest.length,0);assert.deepEqual([...v.sources],['A','B']);
 assert.equal(v.seeders,7);assert.equal(v.size,555);assert.equal(v.fileIdx,0);
});
test('a generic 4K label cannot replace the selected file or fill its missing metadata',()=>{
 const selected=row(16,'720p ENG',{fileIdx:0});
 const generic=row(16,'2160p REMUX ITA',{source:'B',seeders:72,size:8e9,durationSeconds:120});
 for(const hits of [[selected,generic,generic],[generic,selected,selected]]){
   const [v,...rest]=aggregate(hits,movie);
   assert.equal(rest.length,0);
   assert.deepEqual([...v.sources].sort(),['A','B']);
   assert.equal(v.seeders,72);
   assert.deepEqual([v.fileIdx,v.title,v.tags,v.source],[0,selected.title,'ENG?','A']);
   assert.equal(v.size,undefined);
   assert.equal(v.durationSeconds,undefined);
 }
});
test('invalid file indices cannot claim precedence over a valid torrent',()=>{
 const good=row(18,'720p ITA');
 const invalid=[-1,0.5,Number.MAX_SAFE_INTEGER+1].map(fileIdx=>row(18,'2160p REMUX ENG',{fileIdx,source:'B'}));
 const [v]=aggregate([...invalid,good],movie);
 assert.equal(v.title,good.title);
 assert.deepEqual([...v.sources],['A']);
});
test('only reports of the same selected file can supply a missing size and duration',()=>{
 const best=row(17,'2160p REMUX ITA',{fileIdx:2});
 const other=row(17,'1080p ENG',{fileIdx:0,source:'B',size:2e9,durationSeconds:120});
 const same=row(17,'720p',{fileIdx:2,source:'C',size:6e9,durationSeconds:6000});
 for(const hits of [[best,other],[other,best],[same,other,best],[best,other,same]]){
   const [v,...rest]=aggregate(hits,movie);
   assert.equal(rest.length,0);
   assert.deepEqual([v.fileIdx,v.title,v.tags,v.source],[2,best.title,'ITA?','A']);
   assert.deepEqual([...v.sources].sort(),hits.map(h=>h.source).sort());
   assert.equal(v.size,hits.includes(same)?same.size:undefined);
   assert.equal(v.durationSeconds,hits.includes(same)?same.durationSeconds:undefined);
 }
});
test('compact Italian, high resolution Italian and English survive truncation',()=>{
 const data=Array.from({length:50},(_,i)=>row(i,'2160p REMUX FRA'));
 const picked=aggregate([...data,row(55,'1080p ITA',{size:2e9}),row(56,'2160p REMUX ENG'),row(57,'2160p ITA',{size:44e9})],movie,{RESULT_LIMIT:10});
 assert.equal(picked.length,10);
 for(const id of [55,56,57])assert.ok(picked.some(x=>x.hash===row(id,'').hash));
});
test('invalid hashes and unrelated films remain excluded',()=>{
 assert.deepEqual(aggregate([row(1,'ITA',{hash:'invalid'}),row(2,'ENG',{title:'Example 7 2021'})],movie),[]);
});
test('prefer the Worker secret, allow legacy config only as fallback and fail closed',async()=>{
 const status=async(path,env)=>(await worker.fetch(new Request('https://example.test/'+path+'/health'),env,{})).status;
 const both={DEEPSEARCH_TOKEN:'primary',ADDON_TOKEN:'legacy'};
 assert.equal(await status('primary',both),200);
 assert.equal(await status('legacy',both),404);
 assert.equal(await status('legacy',{ADDON_TOKEN:'legacy'}),200);
 assert.equal(await status('primary',{}),503);
 assert.equal(await status('primary2',both),404);
});
test('language hints ignore titles and explicit subtitle markers',()=>{
 const tags=label=>aggregate([row(1,label)],movie)[0].tags;
 for(const v of ['SUB ITA','ITA.SUBS','Sottotitoli Italiani','sub italiano','Italian subtitles'])assert.equal(tags(v),'audio non verificato',v);
 assert.equal(tags('ENG SUB ITA'),'ENG?');
 assert.equal(tags('ITA SUB ENG'),'ITA?');
 assert.equal(tags('ITA_ENG'),'ITA?+ENG?');
 const target={type:'movie',year:2003,aliases:['The Italian Job']};
 assert.equal(aggregate([row(2,'',{title:'The Italian Job 2003 ENG'})],target)[0].tags,'ENG?');
 const results=aggregate([row(1,'2160p REMUX FRA'),row(2,'1080p ENG SUB ITA'),row(3,'720p ITA')],movie,{RESULT_LIMIT:2});
 assert.ok(results.some(x=>x.title.endsWith('720p ITA')));
});
test('underscores and codecs keep the right episode, date cannot override another episode',()=>{
 const t={type:'series',aliases:['Blue Green'],season:1,episode:1,airedDate:'2024-06-25'};
 const check=code=>verifyRelease({title:'Blue_Green_'+code},t);
 for(const code of ['S01E01_ITA','1x01_ITA','S01E01.x265','S01E01-1080p','S01E01_2024_06_25'])assert.ok(check(code),code);
 for(const code of ['S01E02_ITA.2024.06.25','S02E02_2024.06.25','S01E01.E02','S01E01E02_2024.06.25','1x01-02','S01E01_Complete','S01E01_sample'])assert.equal(check(code),null,code);
 assert.ok(check('2024.06.25'));
 assert.equal(verifyRelease({title:'Blue Green 2024.06.25'},{...t,sharedAirDate:true}),null);
 assert.ok(verifyRelease({title:'Blue Green S01E01'},{...t,sharedAirDate:true}));
});
test('a same-day release of multiple episodes requires an episode number end to end',async()=>{
 const original=globalThis.fetch;
 globalThis.fetch=async url=>{
   if(String(url).includes('v3-cinemeta'))return Response.json({meta:{name:'Blue Green',videos:[1,2].map(episode=>({season:1,episode,released:'2024-06-25T02:00:00Z'}))}});
   if(String(url).includes('api.knaben.org'))return Response.json({hits:[
    {title:'Blue Green 2024.06.25',hash:'a'.repeat(40)},
    {title:'Blue Green S01E01_ITA',hash:'b'.repeat(40)}
   ]});
   return Response.json({});
 };
 try{
   const response=await worker.fetch(new Request('https://example.test/test/stream/series/tt1234567:1:1.json'),{DEEPSEARCH_TOKEN:'test',ENABLE_KNABEN:'true',MAX_QUERIES:'1'});
   const {streams}=await response.json();
   assert.deepEqual(streams.map(s=>s.infoHash),['b'.repeat(40)]);
   assert.match(streams[0].description,/ITA\?/);
 }finally{globalThis.fetch=original;}
});

const isolated={ENABLE_CAULDRON_IT:'false',OFFICIAL_IN_STREAMS:'false',DEEPSEARCH_TOKEN:'test',MAX_QUERIES:'5',
 ...Object.fromEntries(['KNABEN','EZTV','YTS','TORLOCK','APIBAY','TORRENTSCSV','TORRENTPROJECT','NYAA',
  'UINDEX','MAGNETZ','BT4G','RARBG','RARBG_SEARCH','BITTORRENTED','LIMETORRENTS','BTDIG','SOLIDTORRENTS']
   .map(id=>['ENABLE_'+id,'false']))
};

test('localized episode codes are accepted only for the requested episode',()=>{
 const target={type:'series',aliases:['Blue Green'],season:1,episode:2};
 for(const title of ['Blue Green S01Ep02 ITA','Blue Green S1 Episodio 2 ITA','Blue Green S1Episodio02 ITA'])
  assert.ok(verifyRelease({title},target),title);
 for(const title of ['Blue Green S01Ep03 ITA','Blue Green S1Episodio02-03 ITA','Blue Green S01Ep02.https://example.test/'])
  assert.equal(verifyRelease({title},target),null,title);
 assert.equal(verifyRelease(row(1,'S01Ep02'),movie),null);
 assert.equal(hashFrom({hash:'A'.repeat(32)}),null);
 assert.deepEqual(aggregate([row(0,'ITA')],movie),[]);
});

test('same-quality metadata and multi-language alternatives survive a large result set',()=>{
 const filler=Array.from({length:95},(_,i)=>row(i+1,'2160p REMUX FRA'));
 const candidates=[row(200,'1080p'),row(200,'1080p ITA ENG'),row(210,'720p MULTI5')];
 const picked=aggregate([...filler,...candidates],movie,{RESULT_LIMIT:80});
 assert.equal(picked.length,80);
 assert.equal(picked.find(x=>x.hash===row(200,'').hash)?.tags,'ITA?+ENG?');
 assert.equal(picked.find(x=>x.hash===row(210,'').hash)?.tags,'MULTI?');
});

test('Italian query and localized metadata remain inside the original request budget',async t=>{
 const queries=[],languages=[];
 t.mock.method(globalThis,'fetch',async input=>{
   const url=new URL(input);
   if(url.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{name:'Blue & Green',originalName:'Original Name',videos:[{season:1,episode:2,released:'2024-06-25'}]}});
   if(url.pathname.includes('/find/')){
     languages.push(url.searchParams.get('language'));
     return Response.json({tv_results:[{id:123,name:'Blu e Verde'}]});
   }
   if(url.pathname.includes('alternative_titles'))return Response.json({results:[]});
   if(url.hostname==='api.knaben.org'){
     const query=url.searchParams.get('q');queries.push(query);
     return Response.json({hits:query==='Blu e Verde S01E02' ? [
       {title:'Blu e Verde S01E02 ITA',hash:'a'.repeat(40),source:'Index A'},
       {_source:{title:'Blue and Green S01E02 ENG',hash:'b'.repeat(40)}},
       {title:'Blu e Verde S01E03 ITA',hash:'c'.repeat(40)}
     ]:[]});
   }
   return Response.json({});
 });
 const res=await worker.fetch(new Request('https://example.test/test/stream/series/tt1234567:1:2.json'),{
   ...isolated,TMDB_API_KEY:'test',ENABLE_KNABEN:'true'
 });
 const {streams}=await res.json();
 assert.deepEqual(languages,['it-IT']);
 assert.equal(queries.length,5);
 assert.equal(new Set(queries).size,5);
 assert.ok(queries.includes('Blue & Green S01E02'));
 assert.ok(queries.includes('Blu e Verde S01E02'));
 assert.ok(queries.includes('Blue & Green S01E02 ITA'));
 assert.equal(streams.length,2);
 assert.ok(streams.every(s=>s.infoHash && !s.externalUrl && !s.url));
});

test('all successful mirrors contribute their distinct releases with no extra calls',async t=>{
 const calls=[];
 t.mock.method(globalThis,'fetch',async input=>{
   const url=new URL(input);calls.push(url.hostname);
   if(url.hostname==='limetorrents.cc')throw Error('offline');
   const hash=(url.hostname.endsWith('.pro')?'a':'b').repeat(40);
   return new Response('<tr bgcolor="white"><td><a href="/example.html">Example VI 2021 ITA</a><a href="https://itorrents.net/torrent/'+hash+'.torrent">test</a></td></tr>');
 });
 const streams=await search(movie,{...isolated,ENABLE_LIMETORRENTS:'true'});
 assert.equal(calls.length,3);
 assert.deepEqual(streams.map(s=>s.infoHash).sort(),['a'.repeat(40),'b'.repeat(40)]);
});

test('one stalled provider cannot erase valid results returned before the deadline',async t=>{
 t.mock.method(globalThis,'fetch',async input=>{
   if(String(input).includes('api.knaben.org'))return Response.json({hits:[row(4,'ITA')]});
   await new Promise(resolve=>setTimeout(resolve,300));
   return Response.json([{id:'6',name:'Example VI 2021 ENG',info_hash:'b'.repeat(40)}]);
 });
 const streams=await search(movie,{...isolated,ENABLE_KNABEN:'true',ENABLE_APIBAY:'true'},Date.now()+80);
 assert.deepEqual(streams.map(s=>s.infoHash),[row(4,'').hash]);
});

test('internal-only stream requests cannot reuse external links cached in mixed mode',async t=>{
 const responses=new Map();
 const original=globalThis.caches;
 globalThis.caches={default:{
   match:async key=>responses.get(String(key))?.clone(),
   put:async(key,value)=>{responses.set(String(key),value);}
 }};
 t.mock.method(globalThis,'fetch',async()=>Response.json({meta:{name:'Le Iene',releaseInfo:'1997'}}));
 try{
   const req=new Request('https://example.test/test/stream/series/tt0887984:28:10.json');
   const mixed=await worker.fetch(req,{...isolated,OFFICIAL_IN_STREAMS:'true'},{waitUntil(){}});
   assert.ok((await mixed.json()).streams.some(s=>s.externalUrl));
   const internal=await worker.fetch(req,isolated,{waitUntil(){}});
   assert.deepEqual(await internal.json(),{streams:[]});
   assert.equal(internal.headers.get('Cache-Control'),'no-store');
 }finally{
   if(original===undefined)delete globalThis.caches;
   else globalThis.caches=original;
 }
});
test('the expanded search preserves more than 80 unique matches while keeping the exact episode',()=>{
 const rows=Array.from({length:180},(_,i)=>row(1000+i,'1080p ENG'));
 assert.equal(aggregate(rows,movie,{RESULT_LIMIT:160}).length,160);
 const t={type:'series',aliases:titleVariants('Blue & Green','series'),season:1,episode:3};
 assert.ok(t.aliases.includes('Blue and Green'));
 assert.ok(verifyRelease({title:'Blue und Green S01E03'},t));
 assert.equal(verifyRelease({title:'Blue und Green S01E04'},t),null);
});

test('reserve real Italian audio in a full list without treating Italian subtitles as a dub',()=>{
 const full=[row(1,'2160p REMUX ITA'),row(2,'2160p ENG'),row(3,'1080p ITA'),row(4,'720p',{fileIdx:1})];
 const saved=new Map();
 const add=(id,audio,fileIdx,until=Date.now()+60000)=>saved.set(row(id,'').hash,
   {fileIdx,until,summary:{audio,subtitles:['it'],forced:[],commentary:[]}});
 const take=()=>aggregate(full,movie,{RESULT_LIMIT:1},saved)[0].hash;
 add(1,['en']);
 assert.equal(take(),row(3,'').hash);
 add(4,['it'],0);
 assert.equal(take(),row(3,'').hash);
 add(4,['it'],1,Date.now()-1);
 assert.equal(take(),row(3,'').hash);
 add(4,['it'],1);
 assert.equal(take(),row(4,'').hash);
 assert.deepEqual(aggregate(full,movie,{RESULT_LIMIT:4},saved).map(r=>r.hash),full.map(r=>r.hash));
});

// Model one batch of public metadata and the bounded probe running alongside it.
function foreground(t,hits,results,conflicts=new Set()){
 const calls=[];
 t.mock.method(globalThis,'fetch',async input=>{
   calls.push(new URL(input).hostname);
   return Response.json({hits});
 });
 const batches=[],finished=[];
 const probe={
   add(rows){batches.push(rows.length);},
   async finish(rows,target){
     finished.push([rows.length,target.year]);
     return {results,conflicts,status:'ready'};
   }
 };
 const report={};
 const run=(limit,saved,overrides={})=>search({...movie,runtimeMinutes:100},
   {...isolated,MAX_QUERIES:'1',ENABLE_KNABEN:'true',RESULT_LIMIT:limit,...overrides},
   Date.now()+3000,probe,report,saved);
 return {run,calls,batches,finished,report};
}
const inspected=(audio,seconds,extra={})=>({fileId:0,multi:false,...extra,
 summary:{audio,subtitles:['it'],forced:[],commentary:[],durationSeconds:seconds}});

test('a duplicate cannot restore a trailer or hide a full-length selected file',async t=>{
 const clip=row(2520,'720p ENG',{fileIdx:0,durationSeconds:120});
 const full=row(2521,'1080p ITA',{fileIdx:3,durationSeconds:6000});
 const hits=[clip,row(2520,'2160p REMUX ITA'),full,row(2521,'2160p REMUX ENG',{durationSeconds:120})];
 const {run}=foreground(t,hits,new Map());
 for(let i=0;i<2;i++){
   const streams=await run(10);
   assert.deepEqual(streams.map(s=>[s.infoHash,s.fileIdx,s.behaviorHints.duration,s.behaviorHints.filename]),
     [[full.hash,3,6000,full.title]]);
   hits.reverse();
 }
});

test('an unindexed duplicate cannot reintroduce a feature as a 47-minute pilot',async t=>{
 const target={type:'series',aliases:['Example'],season:1,episode:1,runtimeMinutes:47};
 const feature=row(2522,'',{title:'Example S01E01 720p ENG',fileIdx:0,durationSeconds:152*60});
 const generic=row(2522,'',{title:'Example S01E01 2160p REMUX ITA'});
 const pilot=row(2523,'',{title:'Example S01E01 1080p ITA',fileIdx:1,durationSeconds:47*60});
 const hits=[feature,generic,pilot];
 t.mock.method(globalThis,'fetch',async()=>Response.json({hits}));
 for(let i=0;i<2;i++){
   const streams=await search(target,{...isolated,MAX_QUERIES:'1',ENABLE_KNABEN:'true'});
   assert.deepEqual(streams.map(s=>s.infoHash),[pilot.hash]);
   hits.reverse();
 }
});

test('a newly inspected Italian dub survives 160 higher-ranked matches without extra lookups or queue fields',async t=>{
 const others=Array.from({length:160},(_,i)=>row(2000+i,'2160p REMUX ENG'));
 const dubbed=row(2500,'720p');
 const results=new Map([[dubbed.hash,inspected(['it'],6000)]]);
 const {run,calls,batches,finished,report}=foreground(t,[...others,dubbed],results);
 const saved=new Map([[dubbed.hash,{until:Date.now()+60000,summary:{audio:['en'],durationSeconds:90}}]]);
 const streams=await run(160,saved,{ENABLE_TRACK_PROBE:'true',TORBOX_TRACKS_API_KEY:'test',
   TRACK_CACHE:{},TRACK_JOBS:{}});
 assert.deepEqual(calls,['api.knaben.org']);
 assert.deepEqual(batches,[161]);
 assert.deepEqual(finished,[[161,2021]]);
 assert.equal(streams.length,160);
 assert.equal(streams.at(-1).infoHash,dubbed.hash);
 assert.deepEqual(streams.at(-1).behaviorHints.deepSearchTracks.audio,['it']);
 assert.equal(report.candidates.length,160);
 assert.deepEqual(report.candidates,streams.map(s=>({hash:s.infoHash,public:true})));
});

test('neither an Italian subtitle nor a sibling file wins an audio slot',async t=>{
 const subtitled=row(2501,'2160p ITA'),sibling=row(2502,'1080p ENG',{fileIdx:1}),hint=row(2503,'720p ITA');
 const results=new Map([[subtitled.hash,inspected(['en'],6000)],
   [sibling.hash,inspected(['it'],6000,{multi:true,fileId:0})]]);
 const {run}=foreground(t,[subtitled,sibling,hint],results);
 assert.deepEqual((await run(1)).map(x=>x.infoHash),[hint.hash]);
});

test('a library conflict frees its slot for a valid result and stays out of the queue',async t=>{
 const wrong=row(2504,'2160p REMUX ITA'),good=row(2511,'1080p ITA');
 const {run,report}=foreground(t,[wrong,good],new Map(),new Set([wrong.hash]));
 const streams=await run(1,undefined,{ENABLE_TRACK_PROBE:'true',TORBOX_TRACKS_API_KEY:'test',
   TRACK_CACHE:{},TRACK_JOBS:{}});
 assert.deepEqual(streams.map(s=>s.infoHash),[good.hash]);
 assert.deepEqual(report.candidates,[{hash:good.hash,public:true}]);
});

test('replace wrong durations before limiting results, preferring actual file timing',async t=>{
 const clip=row(2505,'2160p ITA',{durationSeconds:6000});
 const good=row(2506,'720p ITA',{durationSeconds:90}),cachedClip=row(2507,'1080p ITA');
 const results=new Map([[clip.hash,inspected(['it'],90)],[good.hash,inspected(['it'],6000)]]);
 const {run}=foreground(t,[clip,good,cachedClip],results);
 const saved=new Map([[cachedClip.hash,{until:Date.now()+60000,summary:{audio:['it'],durationSeconds:90}}]]);
 const streams=await run(1,saved);
 assert.deepEqual(streams.map(x=>[x.infoHash,x.behaviorHints.duration]),[[good.hash,6000]]);
});

test('a provider time can still be corrected in the queue when spare slots remain',async t=>{
 const uncertain=row(2508,'2160p ITA',{durationSeconds:90}),good=row(2509,'1080p ITA');
 const other=row(2510,'720p ENG',{durationSeconds:120});
 const {run,report}=foreground(t,[uncertain,good,other],new Map());
 const streams=await run(2,undefined,{ENABLE_TRACK_PROBE:'true',TORBOX_TRACKS_API_KEY:'test',
   TRACK_CACHE:{},TRACK_JOBS:{}});
 assert.deepEqual(streams.map(s=>s.infoHash),[uncertain.hash,good.hash]);
 assert.deepEqual(report.candidates.map(c=>c.hash),[uncertain.hash,good.hash]);
});
