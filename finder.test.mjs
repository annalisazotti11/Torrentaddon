import test from 'node:test'
import assert from 'node:assert/strict'
import {findTitles} from './finder.mjs'

const row=(id,data={})=>({id,type:'movie',name:'Titolo',poster:'https://example.org/p.jpg',year:1997,...data})
const mock=(t,fn)=>t.mock.method(globalThis,'fetch',async url=>Response.json(await fn(new URL(url))))
const meta=(u,data)=>({meta:row(u.pathname.split('/').pop().split('.')[0],data)})
const kv=()=>{
  const data=new Map()
  return {async get(key,type){const v=data.get(key)??null;return type==='json'?JSON.parse(v):v},async put(k,v){data.set(k,v)}}
}
const run=(query,env)=>findTitles({query,env})

test('filtra la regia per nome e cognome in entrambe le lingue',async t=>{
  mock(t,u=>meta(u,{director:u.pathname.includes('tt1375666')?['Christopher Nolan']:['Una persona'],cast:['Christopher Nolan']}))
  for(const query of ['film di Nolan','movies directed by Christopher Nolan','Nolan films','regista Nolan','film diretti da Nollan']){
    const results=await run(query)
    assert.deepEqual(results.map(x=>x.id),['tt1375666'],query)
  }
})
test('conserva solo il cast corretto e massimo sei film',async t=>{
  mock(t,u=>meta(u,{cast:['Checco Zalone']}))
  for(const query of ['Checco Zalone','film con Checco Zalone','Zalone','movies starring Checco Zalone','cecco zalone']) {
    assert.equal((await run(query)).length,6)
  }
  assert.deepEqual(await run('diretti da Checco Zalone'),[])
})
test('trama in due lingue, refuso e titoli simili senza IA',async t=>{
  mock(t,u=>meta(u))
  for(const query of ['iceberg ship','nave contro un iceberg','titanik']) {
    assert.equal((await run(query))[0]?.id,'tt0120338')
  }
  for(const query of ['film come interstellar','movies like interstellar']){
    const hits=await run(query)
    assert.equal(hits.length,6)
    assert.ok(!hits.some(m=>m.id==='tt0816692'))
  }
})
test('titoli già gestiti, URL e dati personali non escono',async t=>{
  const spy=mock(t,()=>null)
  for(const query of ['TitAnic','Interstellar','Il padrino','http://example.org','film di a@b.com','film di 123456789',''])assert.deepEqual(await run(query),[])
  assert.equal(spy.mock.callCount(),0)
})
test('TMDB ignora produttori, attori e persone omonime',async t=>{
  mock(t,u=>{
    if(u.pathname.endsWith('/search/person')) return {results:[{name:'Gino Franco',id:10},{name:'Gino Rossi',id:14}]}
    if(u.pathname.endsWith('/14/movie_credits')) return {crew:[{id:1,job:'Producer'},{id:2,job:'Director',poster_path:'/poster.jpg',title:'Un titolo'}]}
    if(u.pathname.endsWith('/2/external_ids')) return {imdb_id:'tt1234567'}
    return {}
  })
  const hits=await run('film diretti da Gino Rossi',{TMDB_API_KEY:crypto.randomUUID()})
  assert.deepEqual(hits.map(x=>x.id),['tt1234567'])
})
test('cache, verifica titolo e anno, stop dopo otto suggerimenti',async t=>{
  let calls=0
  const env={TRACK_CACHE:kv(),AI:{async run(){calls++;return {response:JSON.stringify([{title:'Prova',year:2001}])}}}}
  mock(t,()=>({metas:[row('tt7654321',{name:'Prova',year:1998}),row('tt1234567',{name:'Prova',year:2001})]}))
  for(let i=0;i<8;i++){
    const results=await run('film ambientato in montagna '+i,env)
    assert.deepEqual(results.map(m=>m.id),['tt1234567'])
  }
  assert.deepEqual(await run('film ambientato in montagna 8',env),[])
  assert.equal((await run('film ambientato in montagna 0',env)).length,1)
  assert.equal(calls,8)
})
test('errori di rete e budget non disponibile',async t=>{
  mock(t,()=>{throw new Error()})
  assert.deepEqual(await run('Nolan'),[])
  let called=false
  const env={AI:{async run(){called=true}},TRACK_CACHE:{async get(){throw new Error()}}}
  assert.deepEqual(await run('film ambientato nello spazio',env),[])
  assert.equal(called,false)
})
test('identificazione libera da descrizioni, ID e anno verificati per JSON strutturato',async t=>{
  const env={TRACK_CACHE:kv(),AI:{async run(model,input){
    assert.ok(input.response_format.json_schema);
    return {result:{response:{matches:[{id:'tt1234567',title:'Example',year:1997},{id:'tt9999999',title:'Wrong',year:2000}]}}}
  }}}
  mock(t,u=>u.pathname.includes('/meta/') ? meta(u,{name:'Example'}) : {metas:[]})
  for (const q of ['film con un viaggiatore','film in cui qualcuno trova la strada','movie with a red car']){
    assert.deepEqual((await run(q,env)).map(m=>m.id),['tt1234567'])
  }
})
