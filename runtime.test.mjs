import test from 'node:test';
import assert from 'node:assert/strict';
import {runtimeMinutes,referenceFor,checkedStreams,fitsRuntime} from './runtime.mjs';
import {verifyRelease,parseTorBoxSearchJSON} from './index.mjs';
import {selectionConflict} from './tracks.mjs';
import {community} from './track-jobs.mjs';
import {deflateRawSync} from 'node:zlib';

const film={type:'movie',aliases:['Example'],year:2022,runtimeMinutes:100};
const feature=referenceFor(film);
const series={type:'series',aliases:['Example'],year:2022,season:1,episode:2};
const hash='f'.repeat(40);
const check=(title,target=film)=>!!verifyRelease({title},target);

test('parse minutes from catalog formats and reject invalid or ambiguous references',()=>{
  for(const s of ['105 min','105 minutes',105,'1h 45m','1h 45min','PT1H45M','01:45:00','105 minuti','PT105M'])
    assert.equal(runtimeMinutes(s),105);
  for(const s of ['1:45','0 min',-1,null,Infinity,'PT-3M',NaN,'95–105 min','01:99:00',[],1800000])
    assert.equal(runtimeMinutes(s),undefined);
});

test('reject clear duration mismatches, allow credits and identified extended cuts',()=>{
  for(const m of [2,35,79,136,250])assert.equal(fitsRuntime(feature,m*60),false);
  for(const m of [80,96,100,120,135])assert.ok(fitsRuntime(feature,m*60));
  for(const tag of ["Director's.Cut",'EXTENDED','Ultimate.Edition','uncut'])
    assert.ok(fitsRuntime(feature,150*60,'Example.2022.'+tag+'.mkv'));
  for(const seconds of [0,null,undefined,NaN,Infinity,-123,600000])assert.ok(fitsRuntime(feature,seconds));
  assert.ok(fitsRuntime(undefined,120));
});

test('a series average alone never excludes a long finale or a legitimate shorter episode',()=>{
  const avg=referenceFor({...series,runtimeMinutes:45,runtimeAverage:true});
  assert.equal(fitsRuntime(avg,120),false);
  for(const m of [10,23,42,90])assert.equal(fitsRuntime(avg,m*60),true);
  assert.ok(fitsRuntime(referenceFor({...series,runtimeMinutes:5,runtimeAverage:true}),90));
});

test('guard suffix and bracket tags in several languages without blocking real titles',()=>{
  for(const tag of ['Trailer2','trailer.01','Teaser','preview','official_trailer','making-of','behind.the.scenes','sneak.peek','featurette','sample','deleted.scenes','contenuti.speciali','трейлер','bande-annonce','extras','TV.Spot','CLIP.1'])
    assert.equal(check('Example.2022.1080p.'+tag+'.mkv'),false,tag);
  assert.equal(check('[Teaser] Example 2022 1080p'),false);
  for(const name of ['Trailer Park Boys','Extra Time','The Making of a Lady','Sample Land'])
    assert.ok(check(name+'.2022.1080p.mkv',{...film,aliases:[name]}),name);
  assert.ok(check('Example.2022.4K.REMASTERED.2025.HEVC.mkv'));
  assert.equal(check('Example.1984.REMASTERED.2022.4K.mkv'),false);
});

test('series with the same title and episode but different start years',()=>{
  for(const ep of ['S01E02','1x02','Stagione.1.Episodio.2']){
    assert.equal(check('Example.1993.'+ep+'.720p',series),false);
    assert.ok(check('Example.2022.'+ep+'.720p',series));
    assert.ok(check('Example.'+ep+'.720p',series));
    assert.ok(check('Example.2024.'+ep+'.720p',{...series,airedDate:'2024-12-03'}));
  }
});

test('a mislabeled release in the library can contain an extra, an older file or a valid feature',()=>{
  const ready={download_present:true,download_finished:true,hash};
  const conflict=(names,fileIdx)=>selectionConflict({...ready,files:names.map((name,id)=>({name,id}))},{hash,fileIdx},film);
  assert.equal(conflict(['Example.1984.mkv']),true);
  assert.equal(conflict(['trailer.mp4']),true);
  assert.equal(conflict(['Sample.01.mkv','Teaser.mp4']),true);
  assert.equal(conflict(['Example.2022.mkv','Example.2022.trailer.mp4']),false);
  assert.equal(conflict(['Example.2022.mkv','Example.2022.trailer.mp4'],1),true);
  assert.equal(conflict(['Example.2022.mkv','Example.2022.trailer.mp4'],0),false);
  assert.equal(conflict(['unrelated.txt']),false);
});

test('community duration is tied to the exact file even with shared tracks',async t=>{
  const data={releaseFiles:2,names:['Example.S01E01.mkv','Example.S01E02.mkv'],sizes:[1,2],sources:['probe','probe'],
    versions:[1,1],minors:[0,0],records:[{chapters:false,duration:2800,tracks:[{type:'audio',language:'ita'}]},
      {chapters:false,duration:122.25,tracks:0}]};
  const pack=Buffer.concat([Buffer.of(2),deflateRawSync(JSON.stringify(data))]).toString('base64');
  t.mock.method(globalThis,'fetch',async()=>Response.json({packs:[{keys:['btih:'+hash],pack}]}));
  const [hit]=await community([{hash,public:true}],s=>check(s,series),new AbortController().signal,async keys=>keys);
  assert.equal(hit.summary.durationSeconds,122.25);
  const clip={infoHash:hash,behaviorHints:{deepSearchTracks:hit.summary}};
  assert.deepEqual(checkedStreams([clip],referenceFor({...series,runtimeMinutes:47})),[]);
});

test('file measurement beats provider hint, official links and unknown copies remain unchanged',()=>{
  const good={infoHash:hash,behaviorHints:{duration:5,deepSearchTracks:{durationSeconds:6000}}};
  const bad={infoHash:hash,behaviorHints:{duration:6000,deepSearchTracks:{durationSeconds:5}}};
  const unknown={infoHash:hash,behaviorHints:{filename:'Example.2022.mkv'}};
  const official={externalUrl:'https://example.invalid/',behaviorHints:{duration:5}};
  const out=checkedStreams([good,bad,unknown,official],feature);
  assert.equal(out[0].behaviorHints.duration,6000);
  assert.deepEqual(out.slice(1),[unknown,official]);
  assert.equal(good.behaviorHints.duration,5);
});

test('only explicit seconds are imported from search adapters, never catalog or unknown units',()=>{
  const [a,b]=parseTorBoxSearchJSON({data:[{hash,name:'Example',duration:90,runtime:90},{hash,name:'Example',duration_seconds:5500}]});
  assert.equal(a.durationSeconds,undefined);
  assert.equal(b.durationSeconds,5500);
});

test('a different explicit movie ID is rejected even when the name and year match',()=>{
  const [entry]=parseTorBoxSearchJSON({data:[{hash,raw_title:'Example.2022.1080p',imdb_id:'tt1234567'}]});
  assert.equal(verifyRelease(entry,{...film,imdb:'tt2345678'}),null);
  assert.ok(verifyRelease(entry,{...film,imdb:'tt1234567'}));
});

test('first episode with only a series average allows a double premiere but rejects a much longer feature',()=>{
  const target={...series,season:1,episode:1,runtimeMinutes:60,runtimeAverage:true};
  const avg=referenceFor(target);
  assert.equal(fitsRuntime(avg,152*60),false);
  for(const minutes of [61,62,120])assert.equal(fitsRuntime(avg,minutes*60),true);
  assert.equal(fitsRuntime(referenceFor({...target,episode:8}),152*60),true);
  assert.equal(fitsRuntime(referenceFor({...target,season:0}),152*60),true);
  assert.equal(fitsRuntime(referenceFor({...target,runtimeAverage:false,runtimeMinutes:152}),152*60),true);
  assert.equal(fitsRuntime(avg,undefined),true);
});

test('older movies, incorrect episode files and ambiguous packs in the library',()=>{
  const conflict=(names,fileIdx)=>selectionConflict({download_present:true,download_finished:true,hash,
    files:names.map((name,id)=>({name,id}))},{hash,fileIdx},series);
  assert.ok(conflict(['Example.and.the.Stone.(2001).mkv']));
  assert.ok(conflict(['Example.and.the.Stone.2001/video.mkv']));
  assert.ok(conflict(['Example.S01E01.mkv']));
  assert.ok(conflict(['Example.S01E02.mkv','Example.2001.mkv'],1));
  assert.equal(conflict(['Example.S01E02.mkv','Example.2001.mkv']),false);
  assert.equal(conflict(['Example.S01E02.2001.A.Space.Odyssey.mkv']),false);
  assert.equal(conflict(['Example.2024/1x02.mkv']),false);
  assert.equal(conflict(['Unknown.2001.mkv']),false);
  assert.equal(check('Example.1993.ITA.S01E02.720p',series),false);
  assert.ok(check('Example.2022.ITA.S01E02.720p',series));
});
