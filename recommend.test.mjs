import test from 'node:test';
import assert from 'node:assert/strict';
import {recordViewing, suggestions, clearViewing} from './recommend.mjs';

const movie = 'tt0120338', show = 'tt0111161', user = 'abc123', second = 'abc1234';
const day = 86400;
function setup(t, respond = () => null) {
  const values = new Map(), calls = [];
  const kv = {
    get: async k => values.get(k)?.value ?? null,
    put: async (name,value,opt) => values.set(name,{name,value,expiration:Math.floor(Date.now()/1000)+opt.expirationTtl}),
    delete: async k => values.delete(k),
    async list({prefix,cursor}) {
      const keys = [...values.values()].filter(r=>r.name.startsWith(prefix));
      const skip = Number(cursor)||0;
      // Small pages catch both pagination and deletion-during-traversal bugs.
      return {keys:keys.slice(skip,skip+2),list_complete:skip+2>=keys.length,cursor:String(skip+2)};
    }
  };
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    calls.push({url,options});
    const body = await respond(url, options);
    if (!body) return new Response(null,{status:503});
    return Response.json(body);
  });
  const defaults = {env:{TRACK_CACHE:kv},profile:user,type:'movie'};
  const record = (args={},query='action=stop&currentTime=850&duration=1000') =>
    recordViewing({...defaults,id:movie,resource:'player',...args,extra:new URLSearchParams(query)});
  const suggest = (params={}) => suggestions({...defaults,...params});
  const clear = (profile=user) => clearViewing({...defaults,profile});
  return {values,calls,record,suggest,clear};
}

test('ignores starts, pauses, incomplete, malformed and library-only events',async t=>{
  const {record,values,calls,suggest}=setup(t);
  for (const q of ['action=start','action=pause','action=stop&currentTime=849&duration=1000',
    'action=stop&currentTime=1&duration=0','action=stop&currentTime=Infinity&duration=50',
    'action=stop&currentTime=1001&duration=1000','action=stop&duration=300']) {
    assert.equal(await record({},q),false);
  }
  for (const q of ['action=libraryAdd','action=libraryRemove','action=stop']) {
    assert.equal(await record({resource:'library'},q),false);
  }
  for (const id of ['../foo','https://bad.example/x','tmdb:123',movie+':1:1','tt123','tt0120338?q=4']) {
    assert.equal(await record({id}),false);
  }
  assert.equal(await record({type:'music'}),false);
  assert.equal(await record({resource:'other'}),false);
  await assert.rejects(record({profile:'abc:123'}),/profile/);
  assert.equal(values.size,0);
  assert.deepEqual(await suggest(),[]);
  assert.equal(calls.length,0);
});

test('85% accepted, deduplicates episodes and allows manual unwatched',async t=>{
  const {record,values}=setup(t);
  assert.equal(await record(),true);
  assert.equal(await record(),false);
  assert.equal(await record({type:'series',id:show+':1:5'}),true);
  assert.equal(await record({type:'series',id:show+':2:1'}),false);
  assert.equal(values.size,2);
  assert.equal(await record({resource:'library',type:'series',id:show},'action=unwatched&videoId='+show+':1:1'),true);
  assert.equal(values.size,1);
  assert.equal(await record({resource:'library',type:'series',id:show},'action=watched'),true);
  assert.equal(values.size,2);
  for (const row of values.values()) {
    assert.match(row.value,/^\d+$/);
    assert.ok(Math.abs(row.expiration-Date.now()/1000-90*day)<2);
  }
});

test('native TTL per title, paged deletion and strict profile isolation',async t=>{
  const {record,values,clear,suggest,calls}=setup(t);
  for (const id of [movie,show,'tt0000001','tt0000002','tt0000003']) await record({id});
  await record({profile:second});
  assert.equal(await clear(),5);
  assert.equal(values.size,1);
  assert.deepEqual(await suggest(),[]);
  values.values().next().value.expiration=Date.now()/1000-1;
  assert.deepEqual(await suggest({profile:second}),[]);
  assert.equal(calls.length,0);
  assert.equal(await clear(second),1);
});

const candidate = (i,props={}) => ({type:'movie',name:'Film '+i,id:'tt'+String(7000000+i),genres:['Adventure'],...props});
function catalog(seed,metas) {
  return url=>url.includes('/meta/') ? {meta:seed} : {metas};
}
test('ranks relevant titles, removes watched, duplicate and irrelevant ones, keeps safe fields',async t=>{
  const list=[
    candidate(1),candidate(2,{cast:['Max Sample']}),candidate(3,{
      links:[{category:'Director',name:'Mary Example',url:'https://test.invalid'}],
      poster:'https://images.metahub.space/poster/medium/tt7000003/img',
      behaviorHints:{x:true},videos:[{id:'xx'}]}),
    candidate(4,{genres:['Romance']}),candidate(5,{id:movie}),
    candidate(6,{poster:'https://images.metahub.space.test.invalid/p',genres:['Adventure','History']}),
    candidate(7,{type:'series'}),candidate(8,{year:3000}),candidate(9,{id:'not-imdb'}),
    candidate(10,{genres:['Horror'],imdbRating:'10'}),
  ];
  const seed={id:movie,type:'movie',genre:['Adventure','History'],cast:['Max Sample'],director:['Mary Example']};
  const {record,calls,suggest}=setup(t,catalog(seed,list));
  await record();
  const result=await suggest();
  assert.deepEqual(result.map(m=>m.name),['Film 3','Film 2','Film 6','Film 1']);
  assert.ok(result[0].poster);
  assert.equal(result[2].poster,undefined);
  assert.ok(!JSON.stringify(result).includes('invalid'));
  assert.ok(!('behaviorHints' in result[0])&&!('videos' in result[0]));
  assert.equal(calls.length,3);
  for(const {url,options} of calls){
    assert.ok(['https://v3-cinemeta.strem.io','https://cinemeta-catalogs.strem.io'].includes(new URL(url).origin));
    assert.ok(!url.includes(user));
    assert.equal(options.redirect,'manual');
    assert.ok(options.signal instanceof AbortSignal);
  }
});

test('cross-media recommendations, maximum ten, bounded requests even for a long history',async t=>{
  const {record,calls,suggest}=setup(t,url=>url.includes('/meta/')
    ? {meta:{id:url.split('/').pop().split('.')[0],type:'movie',genres:['Adventure','Drama']}}
    : {metas:Array.from({length:50},(_,i)=>candidate(i,{type:'series'}))});
  for(let i=0;i<20;i++) await record({id:'tt'+(8000000+i)});
  const out=await suggest({type:'series'});
  assert.equal(out.length,10);
  assert.equal(new Set(out.map(m=>m.id)).size,10);
  assert.equal(calls.length,6);
  assert.equal(out[0].name,'Film 0');
  assert.ok(out.every(m=>m.type==='series'));
});

test('adult flags, 18+ certification, explicit tags and names filtered',async t=>{
  const seed={id:movie,genres:['Adventure']};
  const list=[{adult:true},{isAdult:1},{explicit:true},{ageRating:'18+'},{rated:'NC-17'},
    {genres:['Adult','Adventure']},{name:'XXX Adult'},{behaviorHints:{adult:true}},{}].map((p,i)=>candidate(i,p));
  const {record,suggest}=setup(t,catalog(seed,list));
  await record();
  assert.deepEqual((await suggest()).map(m=>m.name),['Film 8']);
});

test('empty result without usable metadata, neutral partial failure',async t=>{
  const {record,suggest,calls}=setup(t,url=>{
    if(url.includes(show)) throw new Error('unreachable');
    if(url.includes(movie)) return {meta:{id:movie,genres:['Adventure']}};
    if(url.includes('/genre=Adventure')) return {metas:[candidate(7)]};
    return null;
  });
  await record({id:show,type:'series'});
  assert.deepEqual(await suggest(),[]);
  assert.equal(calls.length,1);
  await record();
  assert.deepEqual((await suggest()).map(m=>m.name),['Film 7']);
});

test('fallback uses metadata when all catalogs are unavailable, without suggesting the watched title',async t=>{
  const {record,suggest}=setup(t,url=>{
    if(!url.includes('/meta/'))return null;
    const id=url.split('/').pop().split('.')[0];
    return {meta:{id,type:'movie',name:'Example',genres:id===movie||id==='tt2543164'?['Drama']:['Comedy']}};
  });
  await record();
  assert.deepEqual((await suggest()).map(r=>r.id),['tt2543164']);
});
test('only follows trusted catalog redirects without passing credentials',async t=>{
  const {publicMetadata}=await import('./cinemeta.mjs');
  const redirect=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(options.headers,undefined);
    if(url.includes('other'))return Response.redirect('https://www.strem.io.invalid/path',307);
    if(url.includes('v3-cinemeta'))return Response.redirect('https://cinemeta-catalogs.strem.io/top/catalog/movie/top.json',307);
    return Response.json({metas:[]});
  });
  assert.equal(await publicMetadata('https://v3-cinemeta.strem.io/other'),null);
  assert.deepEqual(await publicMetadata('https://v3-cinemeta.strem.io/catalog/movie/top.json'),{metas:[]});
  assert.equal(redirect.mock.callCount(),3);
});
