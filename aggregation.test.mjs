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
