import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate, titleVariants,verifyRelease} from './index.mjs';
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
import worker from './index.mjs';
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
