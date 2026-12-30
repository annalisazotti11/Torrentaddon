import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import worker from './index.mjs';
const a='A'.repeat(43),b='B'.repeat(43),c='C'.repeat(43);
const hash=v=>createHash('sha256').update(v).digest('hex');
const origin='https://example.test';
function setup() {
  const values=new Map();
  const env={DEEPSEARCH_TOKEN:'test',DISCOVERY_INVITES:JSON.stringify({[hash(a)]:'profile',[hash(b)]:'profile',[hash(c)]:'search'}),TRACK_CACHE:{
    async put(k,v){values.set(k,v)},async get(k){return values.get(k)||null},async delete(k){values.delete(k)},
    async list({prefix}){return {keys:[...values.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name,expiration:Date.now()/1000+1200})),list_complete:true}}
  }};
  const get=(token,path,init)=>worker.fetch(new Request(origin+'/discovery/'+token+'/'+path,init),env);
  return {values,get};
}
test('invitations do not expose original resources, tokens or history',async()=>{
  const {get}=setup();
  for(const key of [hash(a),'test','x'.repeat(43)]) assert.equal((await get(key,'manifest.json')).status,404);
  assert.equal((await get(a,'sources')).status,404);
  const r=await get(a,'manifest.json'), manifest=await r.json();
  assert.ok(!JSON.stringify(manifest).includes(a));
  assert.match(r.headers.get('Cache-Control'),/no-store/);
  assert.equal(manifest.catalogs.length,3);
  assert.deepEqual(manifest.resources.slice(1).map(r=>r.name),['player','library']);
  assert.equal(manifest.catalogs[0].extra[0].isRequired,true);
  const search=await (await get(c,'manifest.json')).json();
  assert.equal(search.catalogs.length,1);
  assert.deepEqual(search.resources,['catalog']);
  assert.equal((await get(c,'library/movie/tt0000001/action=watched.json')).status,404);
  assert.equal((await get(c,'catalog/movie/picks-movie.json')).status,404);
  assert.equal((await get(c,'manage')).status,404);
});
test('Nuvio event path, opt-in, idempotency, reset and profile boundaries',async()=>{
  const {get,values}=setup();
  const event='player/series/tt1234567%3A1%3A2/action=stop&currentTime=9000&duration=10000.json';
  assert.equal((await get(a,event)).status,200);
  assert.equal((await get(a,event)).status,200);
  assert.equal(values.size,1);
  await get(b,'library/movie/tt0000001/action%3Dwatched.json');
  assert.equal(values.size,2);
  assert.equal((await get(a,'manage',{method:'POST',body:'reset=yes'})).status,403);
  const post=await get(a,'manage',{method:'POST',headers:{Origin:origin},body:new URLSearchParams({reset:'yes'})});
  assert.equal(post.status,200);
  assert.equal(values.size,1);
  assert.ok([...values.keys()][0].includes(hash(b)));
  await get(b,'library/movie/tt0000001/action=unwatched.json');
  assert.equal(values.size,0);
});
test('director query rejects unrelated series and unrelated directors',async t=>{
  const {get}=setup();
  t.mock.method(globalThis,'fetch',async s=>{
    const id=s.split('/').pop().split('.')[0];
    const m={id,type:'movie',director:['Christopher Nolan'],name:'Test',poster:'https://images.metahub.space/poster/medium/'+id+'/img'};
    if(id==='tt1375666')m.type='series';
    if(id==='tt0816692')m.director=['Different Director'];
    return Response.json({meta:m});
  });
  const result=await (await get(c,'catalog/other/find/search=film%20di%20Nolan.json')).json();
  assert.equal(result.metas.length,4);
  assert.ok(result.metas.every(m=>m.type==='movie' && !['tt1375666','tt0816692'].includes(m.id)));
  assert.deepEqual(await (await get(c,'catalog/other/find/search=film+di+Nolan&skip=6.json')).json(),{metas:[]});
});
test('fixed smoke check never touches credentials, AI, KV or real viewing history',async t=>{
  const spy=t.mock.method(globalThis,'fetch',async s=>{
    const u=new URL(s);
    assert.ok(['v3-cinemeta.strem.io','cinemeta-catalogs.strem.io'].includes(u.hostname));
    return Response.json({meta:{id:u.pathname.split('/').pop().split('.')[0],type:'movie',director:['Christopher Nolan'],cast:['Checco Zalone'],genres:['Drama'],name:'Fixture',poster:'https://example.test/1.jpg'}});
  });
  const result=await worker.fetch(new Request(origin+'/discovery/demo'),new Proxy({},{get:()=>assert.fail('env read')}));
  const data=await result.json();
  assert.ok(spy.mock.callCount()>0);
  assert.deepEqual(data.examples.map(x=>x.titles.length),[6,6,1]);
});
