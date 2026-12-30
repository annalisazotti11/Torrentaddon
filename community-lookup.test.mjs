import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {candidate,community} from './track-jobs.mjs';

const row=(digit,extra={})=>({hash:digit.repeat(40),public:true,...extra});
const key=r=>'btih:'+r.hash;
const a=row('a'), b=row('b'), c=row('c');
const episode=name=>/^Example\.S01E02\./i.test(name);
const target='Example.S01E02.mkv';
const it=[{type:'audio',language:'ita'}];
const en=[{type:'audio',language:'eng'}];
const signal=new AbortController().signal;
const all=async keys=>keys;

// Synthetic v2 packs, including the protocol's earlier-record track references.
function pack(rows,files){
  const raw=JSON.stringify({
    releaseFiles:files.length,names:files.map(([name])=>name),
    sizes:files.map(()=>1234),sources:files.map(()=>'probe'),
    versions:files.map(()=>1),minors:files.map(()=>0),
    records:files.map(([,tracks])=>({chapters:false,tracks}))
  });
  return {keys:rows.map(key),pack:Buffer.concat([Buffer.of(2),deflateRawSync(raw)]).toString('base64')};
}

function reply(t,packs){
  return t.mock.method(globalThis,'fetch',async()=>Response.json({packs}));
}

test('only allowlisted public hashes surviving the local filter leave the worker',async t=>{
  const hidden=candidate({hash:c.hash,sources:['Private Indexer','TorBox']});
  const allowed=candidate({hash:a.hash,sources:['EZTV']});
  const rows=[hidden,{...allowed,name:'private name',id:42,url:'https://example.invalid/'},
    allowed,b,row('d',{public:'true'}),row('e',{fileIdx:-1}),row('F')];
  const request=reply(t,[pack([hidden,b,a],[[target,it]])]);
  const result=await community(rows,episode,signal,async(keys,s)=>{
    assert.equal(s,signal);
    assert.deepEqual(keys,[key(a),key(b)]);
    // Neither a stray filter result nor a server-supplied alias grants permission.
    return [key(a),key(hidden),key(a),key(row('f'))];
  });
  assert.equal(request.mock.callCount(),1);
  const [url,opts]=request.mock.calls[0].arguments;
  assert.equal(url,'https://community.aiostreams.org/v1/media-info/lookup');
  assert.equal(opts.method,'POST');
  assert.equal(opts.redirect,'manual');
  assert.equal(opts.signal,signal);
  assert.deepEqual(Object.fromEntries(new Headers(opts.headers)),{'content-type':'application/json'});
  assert.deepEqual(JSON.parse(opts.body),{keys:[key(a)]});
  assert.deepEqual(result.map(r=>r.hash),[a.hash]);
});

test('private, missing and unavailable filter results never trigger a lookup',async t=>{
  const request=reply(t,[]);
  assert.deepEqual(await community([row('a',{public:false}),{hash:b.hash}],episode,signal,
    ()=>assert.fail('private hashes reached the filter')),[]);
  assert.deepEqual(await community([a],episode,signal,async()=>[]),[]);
  await assert.rejects(community([a],episode,signal,async()=>{throw new Error('offline');}),/offline/);
  assert.equal(request.mock.callCount(),0);
});

test('selects only the requested episode and ignores samples, extras and non-video files',async t=>{
  reply(t,[
    pack([a],[
      ['Example.S01E01.mkv',it],['Sample/'+target,it],['Extras\\'+target,it],
      ['Example.S01E02.trailer.mp4',it],['Example.S01E02.srt',it],['Season 1\\'+target,en]
    ]),
    pack([b],[['Example.S01E02.sample.mkv',it],['Example.S01E01.mkv',it]]),
    pack([c],[['Example.S01E02.720p.mkv',it],['Example.S01E02.1080p.mp4',en]])
  ]);
  const result=await community([a,b,c],episode,signal,all);
  assert.deepEqual(result.map(r=>[r.hash,r.summary.audio]),[[a.hash,['en']]]);
});

test('aliases share the right tracks while commentary and forced subtitles stay separate',async t=>{
  const tracks=[...en,{type:'audio',language:'ita',commentary:true},
    {type:'subtitle',language:'ita',forced:true},{type:'subtitle',language:'eng'}];
  reply(t,[pack([c,a],[['Example.S01E01.mkv',tracks],[target,0]])]);
  const result=await community([a,b,c],episode,signal,all);
  assert.deepEqual(result.map(r=>r.hash).sort(),[a.hash,c.hash]);
  for(const item of result){
    assert.equal(item.origin,'community');
    assert.deepEqual(item.summary,{audio:['en'],subtitles:['en'],forced:['it'],commentary:['it']});
  }
});

test('discards conflicting releases and never equates pack positions to torrent file indexes',async t=>{
  const d=row('d',{fileIdx:0});
  reply(t,[
    pack([a],[[target,en]]),pack([a],[[target,it]]),
    pack([b],[[target,en],['Example.S01E03.mkv',it]]),
    pack([c,d],[[target,it]])
  ]);
  const result=await community([a,{...b,fileIdx:0},{...c,fileIdx:1},d],episode,signal,all);
  assert.deepEqual(result.map(r=>[r.hash,r.fileIdx]),[[d.hash,0]]);
});

test('rejects failures, malformed envelopes and oversized replies without retrying',async t=>{
  const replies=[new Response(null,{status:429}),Response.json({}),
    Response.json({packs:Array(101).fill(null)}),
    new Response('{"packs":[]}',{headers:{'Content-Length':String(8*1024*1024+1)}})];
  const request=t.mock.method(globalThis,'fetch',async()=>replies.shift());
  for(let i=0;i<4;i++)await assert.rejects(community([a],episode,signal,all),/lookup|length/);
  assert.equal(request.mock.callCount(),4);
});
