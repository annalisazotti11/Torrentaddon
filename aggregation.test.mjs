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
