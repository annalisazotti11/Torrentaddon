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
