import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,search} from './index.mjs';
import {italianLookupTerms} from './italian.mjs';

const name='Invisible Island', it='Isola invisibile', alt='L’isola che non si vede';
const film={type:'movie',year:2025,aliases:[name,it,alt],italianName:it,italianAliases:[it,alt]};
const episode={...film,type:'series',season:2,episode:3};
const normal=s=>s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const terms=target=>italianLookupTerms(target,normal);
const item=(id,title)=>({title,hash:id.repeat(40)});
const env={MAX_QUERIES:'2',ENABLE_ITALIAN_EXPANSION:'true',ENABLE_BT4G:'true',
  ...Object.fromEntries(['KNABEN','CAULDRON_IT','EZTV','YTS','TORLOCK','APIBAY','TORRENTSCSV',
    'TORRENTPROJECT','NYAA','UINDEX','MAGNETZ','RARBG','RARBG_SEARCH','BITTORRENTED',
    'LIMETORRENTS','BTDIG','SOLIDTORRENTS','TVMAZE'].map(id=>['ENABLE_'+id,'false']))};

test('two localized titles, each paired with a year or exact episode code',()=>{
  assert.deepEqual(terms(film),[it+' 2025',it+' 2025',alt+' 2025',alt+' 2025',it+' 2025']);
  assert.deepEqual(terms(episode),[it+' S02E03',it+' 2x03',alt+' S02E03',alt+' 2x03',it+' S02E03']);
  const third='L’isola invisibile';
  const more={...episode,aliases:[...episode.aliases,third],italianAliases:[it,alt,third]};
  assert.deepEqual(terms(more),[...terms(episode).slice(0,4),third+' S02E03']);
});

test('skip duplicates, invalid or unverified aliases and preserve the full episode',()=>{
  const tooLong='Lunga '.repeat(24), invalid='Titolo\nspurio', duplicate='Isola.INVISIBILE';
  const target={...episode,aliases:[...episode.aliases,tooLong,invalid,duplicate],
    italianAliases:[name,'Inventato',invalid,duplicate,tooLong,alt]};
  assert.deepEqual(terms(target),terms(episode));
  assert.equal(terms({...target,italianName:tooLong,italianAliases:[alt]})[0],alt+' S02E03');
  assert.deepEqual(terms({...target,italianName:tooLong,italianAliases:[]}),[]);
});

test('an international title uses both Italian labels and only verified conjunction variants',()=>{
  const base={...episode,aliases:['Blue & Green'],italianAliases:[],italianName:'Blue & Green'};
  assert.deepEqual(terms(base),['Blue & Green S02E03 ITA','Blue & Green 2x03 ITA',
    'Blue & Green S02E03 ITALIAN','Blue & Green 2x03 ITALIAN','Blue & Green S02E03 ITA']);
  assert.equal(terms({...base,aliases:['Blue & Green','Blue e Green']})[2],'Blue e Green S02E03');
});

test('joined audio labels retain uncertain status and still respect track roles',()=>{
  const tags=label=>aggregate([item('1',name+' 2025 1080p '+label)],film)[0].tags;
  for(const s of ['ITAENG','ENGITA','ENGITA.Sub.ITA','ITAENG.Audio.5.1'])
    assert.equal(tags(s),'ITA?+ENG?',s);
  for(const s of ['AudioITA','DUBITA','ITADUB','ItalianAudio','DubbedItalian'])
    assert.equal(tags(s),'ITA?',s);
  for(const s of ['ITAENG.Subtitles','SRT.ITAENG','ENG.SUB.ENGITA','SUBITA','No.AudioITA',
    'Audiodescrizione.ENGITA','ITAaudio.Commentary','senza.DUBITA','ENGITAextra','subITAeng'])
    assert.doesNotMatch(tags(s),/ITA\?/,s);
});

test('a measured main track wins over compound filename hints',()=>{
  const a=item('a',name+' 2025 2160p REMUX ITAENG'), b=item('b',name+' 2025 720p AudioITA');
  const known=new Map([[a.hash,{until:Date.now()+5000,summary:{audio:['en'],subtitles:['it']}}]]);
  assert.equal(aggregate([a,b],film,{RESULT_LIMIT:1},known)[0].hash,b.hash);
});

test('localized metadata can recover a previously missed episode within the same request budget',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input),query=url.searchParams.get('q');
    calls.push(query);
    if(url.hostname!=='bt4gprx.com'||query!==alt+' S02E03')return new Response('<rss/>');
    const rows=['S02E03 AudioITA','S02E04 ITA','S02E03-04 ITA','S02E03 Trailer ITA','2020 S02E03 ITA'];
    return new Response('<rss>'+rows.map((label,i)=>
      '<item><title>'+alt+' '+label+'</title><infoHash>'+String(i+1).repeat(40)+'</infoHash></item>'
    ).join('')+'</rss>');
  });
  const baseline=await search({...episode,italianAliases:[]},env);
  const found=await search(episode,env);
  assert.deepEqual(calls,[name+' S02E03',it+' S02E03',name+' S02E03',alt+' S02E03']);
  assert.equal(baseline.length,0);
  assert.deepEqual(found.map(r=>r.infoHash),['1'.repeat(40)]);
  assert.match(found[0].description,/ITA\?/);
});
