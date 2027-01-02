import test from 'node:test';
import assert from 'node:assert/strict';
import {englishSource} from './caption-source.mjs';

const series = 'tt12345678:1:2', movie = 'tt1234567';
const endpoint = 'https://opensubtitles-v3.strem.io/subtitles/';
const file = (id,shard=5)=>'https://subs'+shard+'.strem.io/en/download/subencoding-stremio-utf8/src-api/file/'+id;
const row = (id,overrides={})=>({lang:'eng',season:1,episode:2,url:file(id),
  subtitleFileName:'Show.S01E02.en.srt',movieReleaseName:'Show.1x02',...overrides});
const srt = text=>'1\n00:00:02,030 --> 00:00:04,560\n'+text+'\n';
const expected = text=>({state:'available',cues:[{start:2030,end:4560,text}]});
const lookup = ()=>englishSource('series',series);
const unavailable = {message:'Subtitle source unavailable'};
function mocked(t,subtitles,files={}) {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push({url,redirect:options.redirect});
    if (calls.length===1) return Response.json({subtitles});
    const body = files[url];
    if (body===undefined) throw new Error('unexpected '+url);
    return body instanceof Response ? body : new Response(body);
  });
  return calls;
}

test('rejects malformed, crossed and non-canonical IDs before networking',async t=>{
  const calls = mocked(t,[]);
  for (const [type,id] of [['tv',series],['movie',series],['series',movie],['movie','tt0000000'],
    ['series','tt123:1:1'],['series',series+'/path'],['series',series+'?x=3'],
    ['series',series+'\n'],['series','tt1234567:1:0'],['movie',[movie]],['movie',null]]) {
    await assert.rejects(englishSource(type,id),{message:'Invalid subtitle target'});
  }
  assert.deepEqual(calls,[]);
});

test('complete Italian anywhere in the listing prevents all English downloads',async t=>{
  const calls = mocked(t,[row(10),row(11),row(12,{lang:'ita',subtitleFileName:'Show.S01E02.it.srt'})]);
  assert.deepEqual(await lookup(),{state:'italian'});
  assert.deepEqual(calls,[{url:endpoint+'series/'+series+'.json',redirect:'manual'}]);
});

test('ignores forced, contradictory, partial, unrelated and non-English rows',async t=>{
  const calls = mocked(t,[row(10,{lang:'ita',forced:true}),row(11,{lang:'ita',season:2}),
    row(12,{episode:1}),row(13,{subtitleFileName:'Show.S01E02.en[forced].srt'}),
    row(14,{movieReleaseName:'Show.1x01'}),row(15,{subtitleFileName:'Show.S01E02E03.srt'}),
    row(16,{subtitleFileName:'Show.S01E03.srt'}),row(17,{label:'Signs & Songs'}),
    row(18,{lang:'deu'}),row(19,{lang:'en'}),row(20,{foreign_parts_only:1})]);
  assert.deepEqual(await lookup(),{state:'no-english'});
  assert.equal(calls.length,1);
});

test('compares the first two distinct files, including English CC, and keeps timing',async t=>{
  const calls = mocked(t,[row(10),row(10),row(11,{url:file(11,1),subtitleFileName:'Show.S01E02.en[cc].srt'}),
    row(12)],{[file(10)]:srt('Today.'),[file(11,1)]:srt('Today we have visitors.')});
  assert.deepEqual(await lookup(),expected('Today we have visitors.'));
  assert.deepEqual(calls.map(x=>x.url),[endpoint+'series/'+series+'.json',file(10),file(11,1)]);
  assert.ok(calls.every(x=>x.redirect==='manual'));
});

test('bracketed descriptions alone cannot beat more dialogue',async t=>{
  mocked(t,[row(10),row(11)],{[file(10)]:srt('I see you.'),[file(11)]:srt('[Door slamming]\n(Heavy rain) Hi.')});
  assert.deepEqual(await lookup(),expected('I see you.'));
});

test('movie accepts missing season fields, ignores forced Italian and uses one healthy file',async t=>{
  const calls = mocked(t,[{lang:'ita',url:file(10),subtitleFileName:'Movie.forzati.srt'},
    {lang:'eng',url:file(11)},{lang:'eng',url:file(12)}],
    {[file(11)]:new Response(null,{status:503}),[file(12)]:srt('Hello.')});
  assert.deepEqual(await englishSource('movie',movie),expected('Hello.'));
  assert.equal(calls[0].url,endpoint+'movie/'+movie+'.json');
});

test('trusts only shard URLs with the exact path and numeric file ID',async t=>{
  const base=file(10);
  const urls=[base.replace('https','http'),base.replace('subs5','anything'),base.replace('.io/','.io.attacker.test/'),
    base.replace('subs5','name@subs5'),base.replace('subs5','subs5:123'),base.replace('/en/','/../'),
    base+'?extra=1',base+'#x',base+'%0a',base+'/second',base+'\n',base.replace('10','id')];
  const calls = mocked(t,urls.map(url=>row(10,{url})));
  await assert.rejects(lookup(),unavailable);
  assert.equal(calls.length,1);
});

test('fails closed on redirect, oversized or malformed subtitle responses',async t=>{
  const bodies = [Response.redirect('https://example.invalid/'),new Response('bad subtitle'),
    new Response(srt('ok'),{headers:{'content-length':'3000000'}}),new Response(srt('[Bells]'))];
  let downloads=0;
  t.mock.method(globalThis,'fetch',async url=>{
    if (url===file(10)) return bodies[downloads++];
    return Response.json({subtitles:[row(10)]});
  });
  for (const unused of bodies) await assert.rejects(lookup(),unavailable);
  assert.equal(downloads,bodies.length);
});

test('empty list is distinct from a service failure, with no error detail leakage',async t=>{
  const replies=[Response.json({subtitles:[]}),Response.json({}),Response.json({subtitles:[null]}),
    new Response('broken'),new Response(null,{status:429}),Response.redirect('https://example.invalid/')];
  t.mock.method(globalThis,'fetch',async ()=>{
    if (!replies.length) throw new Error('unexpected '+file(111));
    return replies.shift();
  });
  assert.deepEqual(await lookup(),{state:'no-english'});
  while (replies.length) await assert.rejects(lookup(),unavailable);
  await assert.rejects(lookup(),unavailable);
});

test('accepts a single, matching Italian episode code without server season fields',async t=>{
  const names=['Show.Stagione.1.Puntata.2.it.srt','Show_Stagione_01_Episodio_02.it.srt','Show.S01Episodio02.it.srt'];
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    return Response.json({subtitles:[{lang:'ita',url:file(10),subtitleFileName:names.shift()}]});
  });
  while(names.length) assert.deepEqual(await lookup(),{state:'italian'});
  assert.equal(calls.length,3);
});

test('wrong episodes and compilations cannot suppress the English fallback or use download slots',async t=>{
  const invalid=['Show.Stagione.1.Episodio.3','Show.Stagione 02 Puntata 2','Show.S01EP02-E03',
    'Show.1x02-03','Show.1x02x03','Show.1x02 & 03','Show.S01E02 + E03','Show.S01E02_E03',
    'Show.Stagione 1 Episodi 2-4','Show.S01E02 to 04','Show.Stagione 1 completa',
    'Show.S01E02.S02E02','Show.S01E02.Puntata_03','Show.S02.E02','Show.E03','Show.Season 2',
    'Show.S01.Complete','Show.S01E02.Sample','Show.S01E02.Trailer','Show.S01E02.Clip.2',
    'Show.S01E02.Scene.Tagliate','Show.S01E02.Director.Commentary','Show.S01E02.Commento.del.regista'];
  const calls=mocked(t,[
    ...invalid.map((name,i)=>row(100+i,{subtitleFileName:name+'.en.srt'})),
    ...invalid.map((name,i)=>row(200+i,{lang:'ita',subtitleFileName:name+'.it.srt'})),
    row(10)],{[file(10)]:srt('Good.')});
  assert.deepEqual(await lookup(),expected('Good.'));
  assert.deepEqual(calls.map(x=>x.url),[endpoint+'series/'+series+'.json',file(10)]);
});

test('ignores partial and forced Italian labels without rejecting non-forced captions',async t=>{
  const partial=[{is_forced:true},{isForced:' TRUE '},{foreignPartsOnly:'True'},
    {label:'Solo scritte'},{label:'Solo canzoni'},{label:'Cartelli e canzoni'},
    {label:'Foreign dialogue only'},{label:'Foreign parts only'},{label:'Italian.Commento.audio'}];
  const calls=mocked(t,[...partial.map((meta,i)=>row(90+i,{...meta,lang:'ita'})),
    row(10,{subtitleFileName:'Show.S01E02-1080p.en.srt',label:'English CC (not forced)'})],
    {[file(10)]:srt('Good.')});
  assert.deepEqual(await lookup(),expected('Good.'));
  assert.equal(calls.length,2);
});

test('movie subtitle metadata rejects episodes, extras and different explicit movie IDs',async t=>{
  const invalid=['Show.Stagione.1.Episodio.2','Show.Puntata.02','Movie.2021.Trailer',
    'Movie.Clip','Movie.2019.Making.Of','Movie.2021.tt9999999','Movie.2021.Dietro.Le.Quinte'];
  const calls=mocked(t,[...invalid.map((name,i)=>({url:file(30+i),lang:'ita',subtitleFileName:name+'.it.srt'})),
    {url:file(77),lang:'ita',imdb_id:'tt9999999'},
    {url:file(10),lang:'eng',subtitleFileName:'Movie.2021.tt1234567.1920x1080.en.srt'}],
    {[file(10)]:srt('Good.')});
  assert.deepEqual(await englishSource('movie',movie),expected('Good.'));
  assert.equal(calls.length,2);
});

test('a title word before a code, complete CC, and disabled forced flag are legitimate',async t=>{
  const calls=mocked(t,[row(10,{lang:'it',label:'CC non forzati',forced:'false',
    subtitleFileName:'Trailer.Park.Show.S01E02.1080p.it.srt',movieReleaseName:'Show.Stagione.1.Puntata.2-720p'})]);
  assert.deepEqual(await lookup(),{state:'italian'});
  assert.equal(calls.length,1);
});

const timed=(step,text,count=14)=>Array.from({length:count},(_,i)=>{
  const stamp=seconds=>new Date(seconds*1000).toISOString().slice(11,19)+',000';
  return [i+1,stamp(i*step)+' --> '+stamp(i*step+2),text].join('\n');
}).join('\n\n');
test('unsupported brief or sparse captions cannot beat a translatable file by character count',async t=>{
  for(const [id,bad] of [[11,timed(3,'Very wordy synopsis.')],[12,timed(40,'Very wordy synopsis.',4)]]){
    const fetches=t.mock.method(globalThis,'fetch',async url=>url===file(10)?new Response(timed(5,'Yes.')):
      url===file(id)?new Response(bad):Response.json({subtitles:[row(id),row(10)]}));
    const data=await lookup();
    assert.equal(data.cues?.[0]?.text,'Yes.');
    fetches.mock.restore();
  }
});

test('acceptTimes selects compatible timings, and rejects all mismatches distinctly',async t=>{
  const mocks=[timed(5,'Yes.'),timed(10,'A much longer dialogue.')];
  t.mock.method(globalThis,'fetch',async url=>url===file(10)?new Response(mocks[0]):
    url===file(11)?new Response(mocks[1]):Response.json({subtitles:[row(10),row(11)]}));
  const chosen=await englishSource('series',series,cues=>cues.at(-1).end<100000);
  assert.equal(chosen.cues?.at(-1)?.end,67000);
  assert.deepEqual(await englishSource('series',series,()=>false),{state:'timing-mismatch'});
});

test('an unusable backup does not mask a timing mismatch or trigger another download',async t=>{
  const calls=mocked(t,[row(10),row(11),row(12)],{[file(10)]:timed(5,'Yes.'),[file(11)]:srt('Bad.')});
  assert.deepEqual(await englishSource('series',series,()=>false),{state:'timing-mismatch'});
  assert.equal(calls.length,3);
});

test('season-pack label is safe only with an exact subtitle name and no conflicting range',async t=>{
  const names=['Show.S01.Complete','Show.Stagione 1 Episodi 3-4','Show.Stagione 2 completa','Show.S01.Complete'];
  const labels=['Show.S01E02.en.srt','Show.S01E02.en.srt','Show.S01E02.en.srt','Show.en.srt'];
  t.mock.method(globalThis,'fetch',async url=>url===file(10)?new Response(srt('Correct.')):
    Response.json({subtitles:[row(10,{movieReleaseName:names.shift(),subtitleFileName:labels.shift()})]}));
  assert.deepEqual(await lookup(),expected('Correct.'));
  while(names.length) assert.deepEqual(await lookup(),{state:'no-english'});
});
test('a movie title numbered Episode 1 is not an explicit TV season and episode',async t=>{
  mocked(t,[{lang:'eng',url:file(10),subtitleFileName:'Space.Saga.Episode.1.1999.en.srt'}],
    {[file(10)]:srt('Correct.')});
  assert.deepEqual(await englishSource('movie',movie),expected('Correct.'));
});
