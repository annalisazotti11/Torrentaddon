import test from 'node:test';
import assert from 'node:assert/strict';
import {processCaptions,subtitleRoute,attachCaptions,serveSrt} from './captions.mjs';
import {parseCaptions,renderSrt} from './caption-codec.mjs';

const origin='https://worker.invalid';
const cdn='https://subs3.strem.io/en/download/subencoding-stremio-utf8/src-api/file/';
const row=(lang='eng',n=1234)=>({url:cdn+n,lang,season:1,episode:2});
const secret='synthetic-key-do-not-publish';
const italian=n=>'Abbiamo un appuntamento per il '+n+'.';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function fixture(t,number,{count=16,subtitles=[row()],translate}={}) {
  const id='tt'+number+':1:2', type='series';
  const job={kind:'it-captions',type,id};
  const source=Array.from({length:count},(_,i)=>({
    start:i*5200+17,end:i*5200+2361,text:'We have an appointment for day '+i+'.'
  }));
  const files=new Map(), queue=[], prompts=[], requests=[];
  const env={
    ENABLE_AUTO_SUBS:'true',TORBOX_SEARCH_API_KEY:secret,
    TRACK_CACHE:{
      async get(k,options){
        if(!files.has(k))return null;
        const {value}=files.get(k);
        return options?.type==='json'?JSON.parse(value):value;
      },
      async put(k,value,{expirationTtl}){files.set(k,{value,expirationTtl});},
      async delete(k){files.delete(k);}
    },
    CAPTION_JOBS:{async send(body,options){queue.push({body:structuredClone(body),options});}},
    AI:{async run(model,options){
      prompts.push({model,options});
      if(options.text)return {translated_text:translate?null:'Ciao'};
      const lines=JSON.parse(options.messages.find(m=>m.role==='user').content);
      const output=Object.fromEntries(Object.entries(lines).map(([key,text])=>
        [key,italian(Number(text.match(/\d+/)[0]))]));
      return {response:JSON.stringify(translate?translate(output):output)};
    }}
  };
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push({url,options});
    if(url==='https://opensubtitles-v3.strem.io/subtitles/'+type+'/'+id+'.json')return Response.json({subtitles});
    if(url===cdn+'1234')return new Response(renderSrt(source));
    throw new Error('unexpected network request');
  });
  const route=()=>subtitleRoute('/subtitles/series/'+encodeURIComponent(id)+'/filename='+secret+'.json',env,origin);
  const status=async()=>(await subtitleRoute('/caption-status/series/'+id+'.json',env,origin)).json();
  const attach=streams=>attachCaptions(streams,env,type,id,origin);
  return {id,job,env,files,queue,prompts,requests,source,route,status,attach};
}

const stream=(source='file',audio=['en'],subtitles=[])=>({
  infoHash:'a'.repeat(40),description:'Synthetic',behaviorHints:{
    deepSearchTrackSource:source,deepSearchTracks:{audio,subtitles}
  }
});

test('long episode checkpoints, resumes once and serves every cue with its original timing',async t=>{
  const f=fixture(t,7654101,{count:449});
  assert.deepEqual(await f.status(),{state:'idle'});
  const first=await f.route();
  assert.equal(first.headers.get('X-DeepSearch-Captions'),'queued');
  assert.deepEqual(await first.json(),{subtitles:[]});
  await f.route();
  assert.deepEqual(f.queue.map(q=>q.body),[f.job]);
  const initial=f.queue.shift().body;
  await processCaptions(initial,f.env);
  assert.deepEqual(await f.status(),{state:'translating',done:12,total:13,sourceCues:449});
  assert.equal(f.queue.length,1);
  const {body:next,options}=f.queue.shift();
  assert.match(next.ticket,uuid);
  assert.deepEqual(next,{...initial,step:1,ticket:next.ticket});
  assert.ok(options.delaySeconds>0);
  const work='caption-work-'+next.ticket;
  assert.ok(f.files.has(work));
  assert.deepEqual(await (await f.route()).json(),{subtitles:[]});
  assert.equal((await serveSrt(new Request(origin),f.env,next.ticket)).status,404);
  await processCaptions(initial,f.env);
  assert.equal(f.prompts.length,12);
  await processCaptions(next,f.env);
  assert.equal(f.files.has(work),false);
  assert.deepEqual(await f.status(),{
    state:'ready',done:13,total:13,sourceCues:449,firstMs:17,lastMs:f.source.at(-1).end
  });
  await processCaptions(next,f.env);
  assert.equal(f.prompts.length,13);
  assert.equal(f.requests.length,2);
  assert.equal(f.queue.length,0);
  assert.doesNotMatch(JSON.stringify(f.prompts),/tt7654101|strem\.io|synthetic-key| --> /);
  assert.doesNotMatch(JSON.stringify(f.requests),/synthetic-key|filename=/);
  const {subtitles}=await (await f.route()).json();
  assert.equal(subtitles.length,1);
  const [sub]=subtitles;
  assert.equal(sub.lang,'ita');
  const handle=sub.id.slice('it-auto-'.length);
  assert.match(handle,uuid);
  assert.notEqual(handle,next.ticket);
  assert.equal(sub.url,origin+'/captions/'+handle+'.srt');
  assert.doesNotMatch(JSON.stringify(sub),/tt7654101|strem\.io|synthetic-key|appointment/);
  const result=await serveSrt(new Request(sub.url),f.env,handle);
  assert.equal(result.status,200);
  assert.match(result.headers.get('Content-Type'),/^application\/x-subrip; charset=utf-8/);
  assert.match(result.headers.get('Content-Disposition'),/^inline/);
  assert.equal(result.headers.get('Referrer-Policy'),'no-referrer');
  assert.equal(result.headers.get('X-Content-Type-Options'),'nosniff');
  const cues=parseCaptions(new Uint8Array(await result.arrayBuffer()));
  assert.deepEqual(cues,f.source.map(({start,end},i)=>({start,end,text:italian(i)})));
  const head=await serveSrt(new Request(sub.url,{method:'HEAD'}),f.env,handle);
  assert.equal(head.status,200);
  assert.equal(head.body,null);
  f.files.delete('caption-srt-'+handle);
  assert.equal((await serveSrt(new Request(sub.url),f.env,handle)).status,404);
});

test('unknown, mismatched and malformed checkpoint tickets cannot retrieve another episode',async t=>{
  const f=fixture(t,7654102,{count:445});
  await processCaptions(f.job,f.env);
  const next=f.queue[0].body;
  await processCaptions({...next,ticket:'../invalid'},f.env);
  for(const extra of [{ticket:crypto.randomUUID()},{id:'tt7654102:1:3'},{step:2}]){
    await assert.rejects(processCaptions({...next,...extra},f.env),{message:'checkpoint'});
  }
  assert.equal(f.prompts.length,12);
  assert.equal((await f.status()).state,'translating');
  assert.ok(f.files.has('caption-work-'+next.ticket));
});

test('inline subtitles attach only to verified non-Italian files, preserving existing options',async t=>{
  const f=fixture(t,7654103);
  const ignored=[stream('community'),stream('file',['und']),stream('file',['it']),stream('file',['en'],['it']),
    {...stream(),infoHash:undefined}];
  const before=structuredClone(ignored);
  assert.equal(await f.attach(ignored),'idle');
  const playable=stream('file',['de']);
  playable.subtitles=[{id:'original',lang:'eng'}];
  assert.equal(await f.attach([playable,...ignored]),'idle');
  assert.equal(f.queue.length,0);
  assert.equal(await f.attach([playable]),'queued');
  assert.deepEqual(f.queue.map(q=>q.body),[f.job]);
  await processCaptions(f.queue.shift().body,f.env);
  assert.equal(await f.attach([playable,...ignored]),'ready');
  assert.deepEqual(ignored,before);
  const [sub]=(await (await f.route()).json()).subtitles;
  assert.deepEqual(playable.subtitles,[{id:'original',lang:'eng'},sub]);
  assert.equal(playable.behaviorHints.deepSearchExternalIT,'auto');
  assert.match(playable.description,/Sub IT IA/);
  assert.match(playable.behaviorHints.indexer,/Sub IT IA/);
});

test('a complete Italian source beats English and never starts the model',async t=>{
  const f=fixture(t,7654104,{subtitles:[row(),row('ita',5678)]});
  await processCaptions(f.job,f.env);
  assert.deepEqual(await f.status(),{state:'italian'});
  assert.deepEqual(await (await f.route()).json(),{subtitles:[]});
  assert.equal(f.requests.length,1);
  assert.equal(f.prompts.length,0);
  assert.equal(f.queue.length,0);
});

test('forced Italian alone does not suppress the English fallback',async t=>{
  const f=fixture(t,7654105,{subtitles:[{...row('ita',5678),forced:true},row()]});
  await processCaptions(f.job,f.env);
  assert.equal((await f.status()).state,'ready');
  assert.equal(f.prompts.length,1);
});

for (const [number,stage,translate] of [
  [7654106,'alignment',()=>({})],
  [7654107,'validation',out=>Object.fromEntries(Object.keys(out).map(k=>[k,'We are here for you.']))],
  [7654108,'quota',()=>{throw new Error('429 '+secret);}]
]) test('failed translation publishes no subtitle or provider details at '+stage,async t=>{
  const f=fixture(t,number,{translate});
  await processCaptions(f.job,f.env);
  if(stage==='alignment'){
    assert.equal((await f.status()).pending,16);
    await processCaptions(f.queue.shift().body,f.env);
  }
  const status=await f.status();
  assert.equal(status.state,'failed');
  assert.equal(status.stage,stage);
  assert.deepEqual(await (await f.route()).json(),{subtitles:[]});
  assert.equal([...f.files.keys()].some(k=>k.startsWith('caption-srt-')),false);
  assert.doesNotMatch(JSON.stringify([...f.files].filter(([key])=>!key.startsWith('caption-work-'))),/synthetic-key|appointment|strem\.io/);
  assert.equal(f.queue.length,0);
});

test('disabled and malformed routes do not start a job or return a private value',async t=>{
  const f=fixture(t,7654109);
  for(const path of ['/subtitles/movie/tt0000000.json','/subtitles/series/tt7654109:01:2.json',
    '/subtitles/series/%xx.json','/subtitles/series/tt7654109%3A1%3A0.json']){
    const response=await subtitleRoute(path,f.env,origin);
    assert.equal(response.status,400);
    assert.deepEqual(await response.json(),{subtitles:[]});
  }
  assert.equal(await subtitleRoute('/other/series/'+f.id+'.json',f.env,origin),null);
  f.files.set('caption-srt-fake',{value:secret});
  assert.equal((await serveSrt(new Request(origin),f.env,'fake')).status,404);
  f.env.ENABLE_AUTO_SUBS='false';
  assert.equal(await f.attach([stream()]),'off');
  assert.deepEqual(await f.status(),{state:'off'});
  assert.deepEqual(await (await f.route()).json(),{subtitles:[]});
  await processCaptions(f.job,f.env);
  assert.equal(f.requests.length+f.queue.length+f.prompts.length,0);
});

test('one bad key is repaired individually with timecodes and other lines intact',async t=>{
  const f=fixture(t,7654110,{translate:out=>({...out,c8:''})});
  const run=f.env.AI.run;
  f.env.AI.run=async(model,options)=>{
    if(!options.text)return run(model,options);
    assert.equal(options.text,'We have an appointment for day 8.');
    return {translated_text:'Abbiamo un appuntamento per il giorno otto.'};
  };
  await processCaptions(f.job,f.env);
  assert.equal((await f.status()).pending,1);
  assert.equal((await (await f.route()).json()).subtitles.length,0);
  await processCaptions(f.queue.shift().body,f.env);
  assert.equal((await f.status()).state,'ready');
  const sub=(await (await f.route()).json()).subtitles[0];
  const r=await serveSrt(new Request(sub.url),f.env,sub.id.slice('it-auto-'.length));
  const decoded=parseCaptions(new Uint8Array(await r.arrayBuffer()));
  assert.equal(decoded[8].text.replace(/\s+/g,' '),'Abbiamo un appuntamento per il giorno otto.');
  assert.equal(decoded[9].start,f.source[9].start);
  assert.equal(decoded[9].text,italian(9));
});
test('a legacy checkpoint resumes only untranslated lines, retaining completed translations',async t=>{
  const f=fixture(t,7654111,{count:449});
  await processCaptions(f.job,f.env);
  const job=f.queue.shift().body;
  const name='caption-work-'+job.ticket;
  const data=JSON.parse(f.files.get(name).value);
  delete data.format;
  data.fixes=[[0,8],[1,1]];
  data.translated[0][8]=null;
  data.translated[1][1]=null;
  f.files.set(name,{value:JSON.stringify(data)});
  await processCaptions(job,f.env);
  const keys=f.prompts.at(-1).options.response_format.json_schema.required;
  assert.deepEqual(keys,['c0','c1']);
  await processCaptions(f.queue.shift().body,f.env);
  assert.equal((await f.status()).state,'ready');
});

const timed=(seconds,extra={})=>{
  const video=stream();
  video.behaviorHints.deepSearchTracks.durationSeconds=seconds;
  Object.assign(video.behaviorHints,extra);
  return video;
};
const spaceCues=(f,lastSecond)=>{
  for(let i=0;i<f.source.length;i++){
    const cue=f.source[i];
    cue.end=Math.round(lastSecond*1000*(i+1)/f.source.length);
    cue.start=cue.end-1800;
  }
};

test('a translation for a 152 minute movie is not attached to a 61 minute episode, even from cache',async t=>{
  const f=fixture(t,7654112);
  spaceCues(f,151*60);
  await processCaptions(f.job,f.env);
  assert.equal((await f.status()).state,'ready');
  const film=timed(152*60),episode=timed(61*60),untimed=timed(undefined,{duration:61*60});
  assert.equal(await f.attach([episode]),'timing-mismatch');
  assert.equal(await f.attach([film,episode,untimed]),'ready');
  assert.equal(episode.subtitles,undefined);
  assert.doesNotMatch(episode.description,/Sub IT IA/);
  assert.equal(untimed.subtitles.length,1);
  assert.equal(film.subtitles.length,1);
  assert.equal(await f.attach([film]),'ready');
  assert.equal(film.subtitles.length,1);
  assert.equal(film.description.match(/Sub IT IA/g).length,1);
  assert.equal(f.prompts.length,1);
});

test('a trailer-length track does not consume any translation quota when video length is verified',async t=>{
  const f=fixture(t,7654113);
  assert.equal(await f.attach([timed(3660),timed(3660),timed(3740),timed(undefined)]),'queued');
  assert.deepEqual(f.queue[0].body,{...f.job,lengths:[3660,3740]});
  await processCaptions(f.queue.shift().body,f.env);
  assert.deepEqual(await f.status(),{state:'timing-mismatch'});
  assert.equal(f.prompts.length,0);
  assert.equal([...f.files.keys()].some(k=>k.startsWith('captions-day-')),false);
});
test('a translated track may end before credits and keeps its timing on compatible versions',async t=>{
  const f=fixture(t,7654114);
  spaceCues(f,55*60);
  const a=timed(61*60),b=timed(53*60),c=timed(152*60);
  await f.attach([a,b,c]);
  await processCaptions(f.queue.shift().body,f.env);
  assert.equal(await f.attach([a,b,c]),'ready');
  assert.equal(a.subtitles[0].url,b.subtitles[0].url);
  assert.equal(c.subtitles,undefined);
  assert.equal((await f.status()).lastMs,55*60*1000);
});
test('the earlier selection schema cannot publish its old unfinished subtitle',async t=>{
  const f=fixture(t,7654115,{count:449});
  await processCaptions(f.job,f.env);
  const job=f.queue.shift().body;
  const name='caption-work-'+job.ticket;
  const data=JSON.parse(f.files.get(name).value);
  data.key=data.key.replace('it-v2-','it-v1-');
  f.files.set(name,{value:JSON.stringify(data)});
  await processCaptions(job,f.env);
  assert.equal(f.prompts.length,12);
  assert.equal(f.queue.length,0);
  assert.equal([...f.files.keys()].some(k=>k.startsWith('caption-srt-')),false);
});
