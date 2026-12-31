import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {diagnose, search} from './index.mjs';

const config=Object.fromEntries([...readFileSync(new URL('./wrangler.toml',import.meta.url),'utf8')
  .matchAll(/^([A-Z_0-9]+)\s*=\s*"([^"]+)"/gm)].map(([,k,v])=>[k,v]));
const env={...config, TMDB_API_KEY:'synthetic'};
const original='The Lighthouse at Noon';
const it='Il faro a mezzogiorno';
const providers=['Bitsearch API','Magnetz','BT4G RSS','TheRarBg Search','SolidTorrents'];
const movie={type:'movie',year:2019,aliases:[original,it],italianName:it,imdb:'tt9999991'};
const series={...movie,type:'series',season:2,episode:1};

function fixture(t,opts={}) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    calls.push(url);
    if(url.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{
      name:original,releaseInfo:'2019',videos:[{season:2,episode:1,released:'2020-06-07T00:00:00Z'}]
    }});
    if(url.pathname.includes('/find/'))return Response.json({
      movie_results:[{title:opts.name??it,id:111}],tv_results:[{name:opts.name??it,id:222}]});
    if(url.pathname.includes('/alternative_titles'))return Response.json({titles:opts.titles||[]});
    return opts.reply?.(url) || Response.json({});
  });
  return calls;
}

for(const [kind,id] of [['movie','tt9999991'],['series','tt9999991:2:1']]) {
  test(kind+': original searches remain intact and five indexes get an Italian lookup',async t=>{
    fixture(t);
    const old=await diagnose(kind,id,{...env,ENABLE_ITALIAN_EXPANSION:'false'});
    const now=await diagnose(kind,id,env);
    assert.deepEqual(now.providers.slice(0,old.requestsScheduled),old.providers);
    const extra=now.providers.slice(old.requestsScheduled);
    assert.deepEqual(extra.map(x=>x.source),providers);
    for (const x of extra) {
      const suffix=kind==='movie'?'2019':['Magnetz','TheRarBg Search'].includes(x.source)?'2x01':'S02E01';
      assert.equal(x.query,it+' '+suffix);
    }
    assert.ok(now.requestsScheduled<=Number(env.MAX_PROVIDER_REQUESTS));
  });
}

test('use an Italian alternate title when the localized title matches the original',async t=>{
  fixture(t,{name:original,titles:[{iso_3166_1:'FR',title:'Le phare'},{iso_3166_1:'IT',title:it}]});
  const d=await diagnose('movie',movie.imdb,env);
  assert.deepEqual(d.providers.filter(p=>p.source==='Magnetz').map(p=>p.query),[original+' 2019',it+' 2019']);
});

test('searching ITA never turns ENG with Italian subtitles into Italian audio',async t=>{
  const hash='1'.repeat(40);
  fixture(t,{reply:url=>url.hostname==='bitsearch.eu' && url.searchParams.get('q')===original+' 2019 ITA'
    ? Response.json({hits:[{title:original+' 2019 ENG Sub ITA',hash}]}) : null});
  const out=await search({...movie,aliases:[original],italianName:undefined},env,Date.now()+6500,null);
  assert.equal(out.length,1);
  assert.match(out[0].description,/ENG\?/);
  assert.doesNotMatch(out[0].description,/ITA\?/);
});

test('additional results are deduplicated and the wrong film year is rejected',async t=>{
  const hash='2'.repeat(40);
  fixture(t,{reply:url=>url.hostname==='bitsearch.eu'?Response.json({hits:
    url.searchParams.get('q')===it+' 2019' ? [
      {title:it+' 2019 1080p ITA',hash},{title:it+' 2020 ITA',hash:'3'.repeat(40)},
      {title:it+' 2019 720p ITA',hash:'4'.repeat(40)}] : [{title:original+' 2019 ENG',hash}]
  }):null});
  const out=await search(movie,env,Date.now()+6500,null);
  assert.deepEqual(out.map(s=>s.infoHash).sort(),[hash,'4'.repeat(40)]);
});

test('localized 2x01 survives but another episode and multi-episode releases do not',async t=>{
  fixture(t,{reply:url=>url.hostname==='magnetz.eu' && url.searchParams.get('query')===it+' 2x01'
    ? Response.json({data:['2x01','2x02','2x01-03'].map((ep,i)=>({
        name:it+' '+ep+' ITA',info_hash:String(i+5).repeat(40)
      }))}) : null});
  const out=await search(series,env,Date.now()+6500,null);
  assert.deepEqual(out.map(s=>s.infoHash),['5'.repeat(40)]);
});

test('disabled sources, provider budget and explicit single-query mode are respected',async t=>{
  fixture(t);
  const disabled={...env,ENABLE_MAGNETZ:'false',ENABLE_BITSEARCH:'false'};
  const d=await diagnose('movie',movie.imdb,disabled);
  assert.ok(d.providers.every(p=>!['Magnetz','Bitsearch API'].includes(p.source)));
  const base=await diagnose('movie',movie.imdb,{...env,ENABLE_ITALIAN_EXPANSION:'false'});
  const tight=await diagnose('movie',movie.imdb,{...env,MAX_PROVIDER_REQUESTS:String(base.requestsScheduled+1)});
  assert.equal(tight.requestsScheduled,base.requestsScheduled+1);
  assert.deepEqual(tight.providers.slice(0,-1),base.providers);
  const single=await diagnose('movie',movie.imdb,{...env,MAX_QUERIES:'1'});
  assert.equal(single.providers.filter(p=>providers.includes(p.source)).length,5);
});

test('overlong alternate titles do not generate truncated broad requests',async t=>{
  fixture(t,{name:'Lunga '.repeat(24)});
  const d=await diagnose('movie',movie.imdb,env);
  assert.equal(d.providers.filter(p=>providers.includes(p.source)).length,5);
});

test('three identical listings share at most three detail requests per invocation',async t=>{
  const rows=[1,2,3,4].map(i=>'<tr><td><a href="/torrent/'+i+'/example/">'+
    original+' 2019 ITA 1080p</a></td></tr>').join('');
  const calls=fixture(t,{reply:url=>{
    if(url.hostname.startsWith('1337x.'))return new Response(
      url.pathname.startsWith('/search/')?'<table><tbody>'+rows+'</tbody></table>':'');
  }});
  await diagnose('movie',movie.imdb,env);
  const details=calls.filter(u=>u.pathname.startsWith('/torrent/'));
  assert.equal(details.length,3);
  assert.equal(new Set(details.map(d=>d.pathname)).size,3);
  assert.ok(calls.length<=50);
});

test('no original query is displaced when extra sources and track probes are enabled',async t=>{
  const calls=fixture(t);
  const opts={...env,TORBOX_TRACKS_API_KEY:'synthetic',TORBOX_SEARCH_API_KEY:'synthetic',
              TSP_API_KEY:'synthetic'};
  const baseline=await diagnose('series',series.imdb+':2:1',{...opts,ENABLE_ITALIAN_EXPANSION:'false'});
  calls.length=0;
  const active=await diagnose('series',series.imdb+':2:1',opts);
  assert.deepEqual(active.providers.slice(0,baseline.requestsScheduled),baseline.providers);
  assert.ok(calls.length<=45);
  assert.equal(JSON.stringify(active).includes('synthetic'),false);
});
