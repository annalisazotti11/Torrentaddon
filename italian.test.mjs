import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRelease as verify, diagnose, aggregate} from './index.mjs';
import {parseCauldronIT, searchCauldronIT} from './italian.mjs';

// Offline fixtures. No global fetch or real provider request is needed.
const movie = {type:'movie', imdb:'tt0000001', year:2020, aliases:['Film Test']};
const series = {type:'series', imdb:'tt0000002', season:2, episode:3, year:2019, aliases:['Serie Test']};
const infoHash = 'AB'.repeat(20);
const film = 'Film.Test.2020.1080p.WEB-DL.ITA.ENG.mkv';
function sample(title = film, overrides = {}) {
  return {
    name:'🧙 Cauldron • Test • 1080p • P2P', infoHash,
    title:title + '\nQuality: 1080p\nSeeds: 15\nSize: 1.25 GB',
    behaviorHints:{indexer:'Test', seeders:15}, ...overrides
  };
}

const parse = (streams, target = movie) => parseCauldronIT({streams}, target, verify);

test('only whitelisted metadata survives, exact hashes deduplicate', () => {
  const row = sample(film, {sources:['tracker:ignored'],fileIdx:0});
  assert.deepEqual(parse([row,row]), [{
    title:film, hash:infoHash.toLowerCase(), size:1.25*1024**3, seeders:15, source:'Cauldron IT', fileIdx:0
  }]);
  assert.deepEqual(parse([row,sample('Film.Test.2020.720p.ITA')]), []);
});

test('accepts single explicit episodes, parses MB and fallback seed counts', () => {
  for (const code of ['S02E03','2x03','Stagione.2.Episodio.3','2019.S02E03']) {
    const title = 'Serie.Test.'+code+'.1080p.Audio.Italiano.AAC';
    const row = sample(title, {behaviorHints:{},title:title+'\nSeeds: 9\nSize: 812 MB'});
    assert.deepEqual(parse([row],series), [{title,hash:infoHash.toLowerCase(),size:812*1024**2,seeders:9,source:'Cauldron IT'}]);
  }
});

test('rejects subtitles, missing or ambiguous languages, and language in title only', () => {
  for (const tag of ['ENG.SUB.ITA','Multiaudio','ENG','Italian.Subtitles','MULTI.ITA.ENG.SUBS',
    'Sottotitoli.in.italiano','No.ITA','SUB-ENG-ITA','ENG.ITA.Subs','SUBITA','ENG.MUL','ENG.hardsub.ita']) {
    assert.deepEqual(parse([sample('Film.Test.2020.1080p.'+tag)]), [], tag);
  }
  assert.deepEqual(parse([sample('Italian.Test.2020.1080p.ENG')], {...movie, aliases:['Italian Test']}), []);
  assert.deepEqual(parse([sample('Film.Test.2020.1080p.ENG',{name:'Cauldron • ITA • P2P'})]), []);
  assert.equal(parse([sample('Film.Test.2020.1080p.ITALIAN.AC3.SUB.ENG')]).length,1);
});

test('one audio classifier for the Italian adapter and candidate ranking, including mixed lists',()=>{
  const cases=[
    ['ITA.ENG.SUB.ITA','ITA?+ENG?'],
    ['ITA.ENG.Sottotitoli.italiani','ITA?+ENG?'],
    ['Audio.Italiano.e.Inglese.Sub.ITA.ENG','ITA?+ENG?'],
    ['Audio.IT.EN.Subtitles.English','ITA?+ENG?'],
    ['SUB.ENG.ITA.Audio.IT','ITA?'],
    ['Doppiaggio.italiano.Sub.in.inglese','ITA?'],
    ['Audio.ITA.Subs','ITA?'],
    ['ITA.SUBENG','ITA?'],
    ['ITA.ENG.SUBS','audio non verificato'],
    ['ENG.SUBS.FRA.ITA','ENG?'],
    ['ENG_SUB_in_italiano','ENG?'],
    ['English.Audio.Italian.Subtitles','ENG?'],
    ['Sottotitoli.in.Italiano.Audio.Inglese','ENG?'],
    ['Audio.ENG.No.ITA','ENG?'],
    ['ENG.5.1.Commento.del.regista.ITA','ENG?'],
    ['ENG.AAC.Italian.Audio.Commentary','ENG?'],
    ['ITA.Commentaries','audio non verificato'],
    ['Senza.audio.italiano','audio non verificato'],
    ['ITA.non.disponibile','audio non verificato'],
    ['SDH.ITA','audio non verificato'],
    ['IT','audio non verificato']
  ];
  for(const [suffix,expected] of cases){
    const title='Film.Test.2020.1080p.'+suffix;
    const [row]=aggregate([{title,hash:infoHash}],movie);
    assert.equal(row.tags,expected,suffix);
    assert.equal(parse([sample(title)]).length,Number(expected.includes('ITA?')),suffix);
  }
});

test('a specific track role qualifies the adjacent language, not a separate dub',()=>{
  const tags=suffix=>aggregate([{title:'Film.Test.2020.1080p.'+suffix,hash:infoHash}],movie)[0].tags;
  for(const role of ['Audio Description','Director Commentary','Closed Captions','SRT',
    "Director's Commentary",'Audio Commentary','Audiodescrizione','Audio-descrizione',
    'Descrizione audio','Commento del regista','Commento audio','Sottotitoli per non udenti',
    'Didascalie','CC','SDH','WebVTT','PGS','ASS']){
    assert.equal(tags('ENG ITA '+role),'ENG?',role);
    assert.equal(tags('ITA ENG '+role),'ITA?',role);
    assert.equal(tags('Italiano '+role),'audio non verificato',role);
    assert.equal(tags(role+' in Italiano'),'audio non verificato',role);
    assert.equal(tags('ENG '+role+' ITA'),'ENG?',role);
    assert.equal(tags(role+' ITA Audio ENG'),'ENG?',role);
    assert.deepEqual(parse([sample('Film.Test.2020.1080p.ENG ITA '+role)]),[],role);
  }
});

test('dual audio remains eligible when a special track has a separate label',()=>{
  for(const suffix of ['ITA.ENG.Audio.5.1',"ITA.ENG.Director's.Cut",'Audio.Italiano.e.Inglese',
    'ITA.ENG.AAC.ITA.Audio.Description','ENG.ITA.AC3.ENG.Director.Commentary',
    'Audio.ITA.ENG.Closed.Captions.in.Italiano','ENG.ITA.Sub.ITA.SRT']){
    const title='Film.Test.2020.1080p.'+suffix;
    assert.equal(aggregate([{title,hash:infoHash}],movie)[0].tags,'ITA?+ENG?',suffix);
    assert.equal(parse([sample(title)]).length,Number(!suffix.endsWith('.SRT')),suffix);
  }
});

test('an explicit Italian dub keeps its reserved place ahead of an Italian subtitle list',()=>{
  const title='Film.Test.2020.';
  const rows=['2160p.REMUX.ENG.SUB.FRA.ITA','1080p.ITA.SUB.ENG'].map((suffix,n)=>({
    title:title+suffix, hash:String(n+1).repeat(40)
  }));
  const [picked]=aggregate(rows,movie,{RESULT_LIMIT:1});
  assert.equal(picked.title,rows[1].title);
});

test('rejects mismatched, missing and ambiguous years, and non-films', () => {
  for (const code of ['2019','2020.2021','1080p','2020.S01E01','2020.2x03','2020.Pack','2020.Cofanetto']) {
    assert.deepEqual(parse([sample('Film.Test.'+code+'.ITA')]), [], code);
  }
  assert.deepEqual(parse([sample('Altro.Film.2020.ITA')]), []);
});

test('rejects incorrect episodes, ambiguous packs and dates alone', () => {
  for (const code of ['S03E03','S02E04','S02','S02E03E04','S02E03-S02E04','S02E03.04','S02E03+E04',
    'S02E03.to.08','2016.S02E03','S02E03.Completa','2x03.2x04','2019.01.01','S02E03.Season.Pack']) {
    assert.deepEqual(parse([sample('Serie.Test.'+code+'.ITA')],series), [], code);
  }
  assert.deepEqual(parse([sample('Serie.Test.S02E03.ITA',{name:'🧙 Cauldron • 📦 Pack • P2P',fileIdx:0})],series), []);
});

test('skips foreign data, mismatched files, unusable sizes and sidecar files', () => {
  for (const field of [{url:'invalid'},{externalUrl:'invalid'},{fileIdx:2},{fileIdx:'0'},
    {behaviorHints:{filename:'other.mkv'}},{infoHash:'0'.repeat(40)},{infoHash:'A'.repeat(39)},
    {title:film},{title:film+'\nSize: 0 MB'},{title:film+'\nSize: 1 GB\nSize: 2 GB'},
    {title:film+'\nSeason pack: plays S02E03\nSize: 1 GB'},{name:'Cauldron • Cached'}]) {
    assert.deepEqual(parse([sample(film,field)]), []);
  }
  for (const ext of ['.srt','.exe','.rar','.torrent','.lnk','/other.mkv','\u202eexe']) {
    assert.deepEqual(parse([sample(film+ext)]), []);
  }
  for (const value of [null, 1, {}, {streams:[null,[],{},false]}]) assert.deepEqual(parseCauldronIT(value, movie, verify),[]);
});

test('mandatory main verifier can veto a plausible declaration', () => {
  let called = 0;
  assert.deepEqual(parseCauldronIT({streams:[sample()]}, movie, (entry, target, strict) => {
    called++;
    assert.deepEqual(entry,{title:film});
    assert.equal(target,movie);
    assert.equal(strict,true);
    return null;
  }), []);
  assert.equal(called,1);
});

test('single request, fixed host, credential-free config, no redirects or personal data', async () => {
  for (const target of [movie,series]) {
    let calls=0;
    await searchCauldronIT({...target, token:'private'}, async (input, options) => {
      calls++;
      const url = new URL(input);
      assert.equal(url.origin,'https://cauldron.forthewizards.uk');
      assert.equal(url.search + url.hash + url.username + url.password,'');
      const [,conf,...parts] = url.pathname.split('/');
      assert.deepEqual(JSON.parse(Buffer.from(conf,'base64url').toString()),{providers:[],preferred_languages:['italian']});
      assert.equal(parts.join('/'), target === movie ? 'stream/movie/tt0000001.json' : 'stream/series/tt0000002:2:3.json');
      assert.deepEqual(options.headers,{Accept:'application/json'});
      assert.equal(options.redirect,'error');
      assert.equal(options.signal.aborted,false);
      assert.deepEqual(Object.keys(options).sort(),['headers','redirect','signal']);
      return Response.json({streams:[]});
    },verify);
    assert.equal(calls,1);
  }
});

test('invalid targets cause zero outgoing requests', async () => {
  for (const target of [null,{...movie,year:null},{...movie,imdb:'tt0000001/../../'},{...movie,type:'../movie'},
    {...series,episode:'3'},{...series,season:0.5},{...series,episode:0},{...series,aliases:[]}]) {
    assert.deepEqual(await searchCauldronIT(target,()=>assert.fail('unexpected request'),verify),[]);
  }
});

test('accepts the documented response, ignores HTML and oversized bodies', async () => {
  const payload = {streams:[sample()]};
  assert.equal((await searchCauldronIT(movie, async()=>Response.json(payload),verify)).length,1);
  for (const res of [
    new Response(JSON.stringify(payload),{headers:{'Content-Type':'text/html'}}),
    Response.json(payload,{headers:{'Content-Length':'999999999'}}),
    Response.json({...payload,large:'x'.repeat(1024**2)})
  ]) assert.deepEqual(await searchCauldronIT(movie,async()=>res,verify),[]);
});

test('HTTP errors propagate to the existing diagnostics without retry', async () => {
  let calls = 0;
  await assert.rejects(searchCauldronIT(movie, async()=>{ calls++;throw new Error('HTTP 429'); },verify),/HTTP 429/);
  assert.equal(calls,1);
});

test('one additional metadata request inside the fixed budget, Italian alias in the same query limit', async t=>{
  const hits=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{name:'Example Title',year:2020}});
    if(url.pathname.includes('/find/'))return Response.json({movie_results:[{id:10,title:'Film Test'}]});
    if(url.hostname==='cauldron.forthewizards.uk'){
      hits.push(url);
      return Response.json({streams:[sample()]});
    }
    return Response.json({});
  });
  const env={TMDB_API_KEY:'test',MAX_PROVIDER_REQUESTS:'12',MAX_QUERIES:'3'};
  const d=await diagnose('movie',movie.imdb,env);
  assert.equal(d.providers.find(x=>x.source==='Cauldron IT').accepted,1);
  assert.ok(d.queries.includes('Film Test 2020 ITA'));
  assert.ok(d.requestsScheduled<=12);
  await diagnose('movie',movie.imdb,{...env,ENABLE_CAULDRON_IT:'false'});
  assert.equal(hits.length,1);
});
