import test from 'node:test';
import assert from 'node:assert/strict';
import {aggregate,search} from './index.mjs';
const movie={type:'movie',aliases:['It'],year:2017};
const item=(id,label)=>({hash:id.repeat(40),title:'It.2017.'+label,source:'Test',seeders:4});
const summary=(audio,extras)=>({audio,subtitles:[],forced:[],commentary:[],...extras});
const env={MAX_QUERIES:'1',ENABLE_KNABEN:'true',ENABLE_CAULDRON_IT:'false',
  ...Object.fromEntries(['EZTV','YTS','TORLOCK','APIBAY','TORRENTSCSV','TORRENTPROJECT','NYAA',
    'UINDEX','MAGNETZ','BT4G','RARBG','RARBG_SEARCH','BITTORRENTED','LIMETORRENTS','BTDIG','SOLIDTORRENTS']
    .map(id=>['ENABLE_'+id,'false']))};

test('do not reserve the Italian slot for a known secondary track with an unresolved main language',()=>{
  const a=item('a','2160p.REMUX.ITA'),b=item('b','720p.ITA');
  const first=info=>aggregate([a,b],movie,{RESULT_LIMIT:1},
    new Map([[a.hash,{until:Date.now()+10000,summary:info}]]))[0].hash;
  for(const key of ['commentary','forced','subtitles','descriptive']){
    for(const codes of [[],['en','und']]){
      assert.equal(first(summary(codes,{[key]:['it']})),b.hash,key);
      assert.equal(first(summary(codes,{[key]:['en']})),a.hash,key);
    }
    assert.equal(first(summary(['it'],{[key]:['it']})),a.hash,key);
  }
});

test('downstream filename hints agree with measured tracks and preserve the movie It',async t=>{
  const hits=[item('a','1080p.ENG.SUB.IT.🇮🇹.mkv'),item('b','1080p.ENG.ITA.🇮🇹'),
    item('c','720p.IT.EN.🇺🇸.🇬🇧.🇮🇹'),item('d','720p.ITA.ENG'),item('e','720p.ENG.ITA')];
  const info=[summary(['en'],{subtitles:['it']}),summary(['und'],{descriptive:['it']}),
    summary(['it']),summary([],{commentary:['it']}),summary(['und'],{forced:['en']})];
  t.mock.method(globalThis,'fetch',async()=>Response.json({hits}));
  const probe={add(){},async finish(){return {results:new Map(hits.map((r,i)=>[r.hash,{summary:info[i]}]))}}};
  const streams=await search(movie,env,Date.now()+2000,probe);
  const names=hits.map(r=>streams.find(s=>s.infoHash===r.hash)?.behaviorHints.filename);
  assert.deepEqual(names,['It.2017.1080p.mkv','It.2017.1080p.ENG','It.2017.720p','It.2017.720p.ENG','It.2017.720p.ITA']);
});
