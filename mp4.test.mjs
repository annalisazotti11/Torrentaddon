import test from 'node:test';
import assert from 'node:assert/strict';
import {locateMoov,parseMp4Tracks,parseMp4Sparse} from './mp4.mjs';
import {languageSummary} from './tracks.mjs';

const u32 = n => {const b=Buffer.alloc(4); b.writeUInt32BE(n); return b;};
const join = (...parts) => Buffer.concat(parts.map(p=>typeof p==='string' ? Buffer.from(p) : p));
function box(type,...parts) {
  const body=join(...parts);
  return join(u32(body.length+8),type,body);
}
const wide = (type,size) => join(u32(1),type,u32(Math.floor(size/4294967296)),u32(size%4294967296));
const ftyp = box('ftyp','isom',u32(0),'isom');
const file = (...tracks) => join(ftyp,box('moov',...tracks));
function mvhd(v,scale,ticks) {
  const body=Buffer.alloc(v===1 ? 112 : 100);
  body[0]=v;
  body.writeUInt32BE(scale,v===1 ? 20 : 12);
  if (v===1) body.writeBigUInt64BE(BigInt(ticks),24);
  else body.writeUInt32BE(ticks,16);
  return box('mvhd',body);
}
function track(handler,lang='eng',opt={}) {
  const {v=0,id=1,enabled=true,codec='mp4a',flags=0,tag='',chapters=[],name=''} = opt;
  const md = Buffer.alloc(v ? 36 : 24);
  md[0]=v;
  const code=[...lang].reduce((n,c)=>n*32+c.charCodeAt(0)-96,0);
  md.writeUInt16BE(code,v?32:20);
  const tk = Buffer.alloc(v ? 96 : 84);
  tk[0]=v; tk[3]=Number(enabled); tk.writeUInt32BE(id,v?20:12);
  return box('trak',box('tkhd',tk),
    box('tref',box('chap',...chapters.map(u32))),
    box('mdia',box('hdlr',Buffer.alloc(8),handler,Buffer.alloc(12),name,'\0'),
      box('mdhd',md),...(tag?[box('elng',u32(0),tag,'\0')]:[]),
      box('minf',box('stbl',box('stsd',u32(0),u32(1),
        box(codec,Buffer.alloc(8),u32(flags),Buffer.alloc(26))),...(opt.tables||[])))));
}

test('MP4 distinguishes audio, captions and disabled alternative tracks',()=>{
  const video=track('vide','ita',{codec:'avc1',id:10});
  const de=track('soun','deu',{codec:'ec-3',name:'Original'});
  const en=track('soun','eng',{v:1,id:2,enabled:false});
  const it=track('sbtl','ita',{codec:'tx3g',id:3,flags:0x40000000});
  const head=join(file(video,de,en,it),u32(100000),'mdat');
  assert.deepEqual(parseMp4Tracks(head),[
    {type:'audio',language:'deu',name:'Original',codec:'ec-3',forced:false,default:true},
    {type:'audio',language:'eng',name:'',codec:'mp4a',forced:false,default:false},
    {type:'subtitle',language:'ita',name:'',codec:'tx3g',forced:false,default:true}
  ]);
});

const tagged=(trak,...tags)=>box('trak',trak.subarray(8),box('udta',...tags));
const kind=(role,scheme='urn:mpeg:dash:role:2011')=>box('kind',u32(0),scheme,'\0',role,'\0');
test('MP4 reads DASH roles per track in both complete and sparse metadata',async()=>{
  const bytes=file(
    tagged(track('soun','eng',{enabled:false}),kind('dub')),
    tagged(track('soun','ita',{id:2}),kind('alternate'),kind('description')),
    tagged(track('soun','ita',{id:3}),kind('commentary')),
    tagged(track('subt','ita',{id:4,codec:'wvtt'}),kind('forced-subtitle')),
    tagged(track('sbtl','eng',{id:5,codec:'tx3g'}),kind('commentary')),
    tagged(track('sbtl','fra',{id:6,codec:'tx3g'}),kind('caption')));
  const normal=parseMp4Tracks(bytes);
  assert.deepEqual(languageSummary(normal),{
    audio:['en'],subtitles:['fr'],forced:['it'],commentary:['it'],descriptive:['it']
  });
  const sparse=await parseMp4Sparse(bytes.subarray(0,200),bytes.length,async(p,n)=>bytes.subarray(p,p+n));
  assert.deepEqual(sparse,normal);
});

test('MP4 user labels and handler names can both identify supplementary audio',()=>{
  const bytes=file(
    tagged(track('soun','ita',{name:'Director commentary'}),box('name','Italiano')),
    tagged(track('soun','ita',{id:2,name:'Audio Description'}),box('name','Italiano')),
    tagged(track('soun','eng',{id:3,name:'SoundHandler'}),box('name','Audiodescrizione')),
    tagged(track('soun','deu',{id:4,name:'SoundHandler'}),box('name','Main')));
  assert.deepEqual(languageSummary(parseMp4Tracks(bytes)),{
    audio:['de'],subtitles:[],forced:[],commentary:['it'],descriptive:['it','en']
  });
});

test('MP4 never uses an unrelated scheme, malformed role, or hidden payload as a role',()=>{
  const bytes=file(tagged(track('soun','ita'),
    kind('description','example:unrelated'),box('free',kind('commentary')),
    box('kind',u32(0),'urn:mpeg:dash:role:2011\0commentary'),
    box('kind',u32(1),'urn:mpeg:dash:role:2011\0description\0'),
    box('kind',u32(0),'urn:mpeg:dash:role:2011\0description\0other\0')));
  assert.deepEqual(languageSummary(parseMp4Tracks(bytes)),{
    audio:['it'],subtitles:[],forced:[],commentary:[]
  });
});

test('Movie duration uses mvhd timescale and v0 or full 64-bit v1 ticks',()=>{
  const a=track('soun','ita');
  const normal=parseMp4Tracks(file(mvhd(0,1000,6240500),a));
  assert.equal(normal.durationSeconds,6240.5);
  assert.deepEqual(normal,parseMp4Tracks(file(a)));
  assert.equal(parseMp4Tracks(file(a,mvhd(1,1000000,6240500000))).durationSeconds,6240.5);
});

test('Missing, ambiguous, fragmented or invalid mvhd leaves duration unknown with validated tracks',()=>{
  const ok=mvhd(0,1000,30000);
  for (const bad of [ok.subarray(0,0),box('mvhd',Buffer.alloc(10)),box('mvhd',Buffer.of(1),Buffer.alloc(29)),
    mvhd(0,0,100),mvhd(0,1000,0),mvhd(0,1000,0xffffffff),mvhd(1,1000,0xffffffffffffffffn),
    mvhd(2,1000,100),join(ok,ok),join(ok,box('mvex')),box('free',ok)]) {
    const rows=parseMp4Tracks(file(bad,track('soun','ita')));
    assert.equal(rows[0].language,'ita');
    assert.equal(rows.durationSeconds,undefined);
  }
});

test('Sparse mp4 reuses available mvhd data and spends no extra request on missing duration',async()=>{
  const a=track('soun','ita'), timing=mvhd(0,1000,90000);
  const bytes=file(a,timing);
  let calls=0;
  const fetchRange=async(p,n)=>{ calls++; return bytes.subarray(p,p+n); };
  const cut=bytes.length-timing.length+8;
  const noTime=await parseMp4Sparse(bytes.subarray(0,cut),bytes.length,fetchRange);
  assert.equal(noTime[0].language,'ita');
  assert.equal(noTime.durationSeconds,undefined);
  assert.equal(calls,0);
  const withTime=await parseMp4Sparse(bytes.subarray(0,cut+20),bytes.length,fetchRange);
  assert.equal(withTime.durationSeconds,90);
  assert.equal(calls,0);
});

test('MP4 extracts IETF tags, forced tracks, captions and ignores chapter text',()=>{
  const head=file(track('subt','eng',{tag:'it-IT',codec:'tx3g',flags:0xc0000000,id:1}),
    track('text','ita',{codec:'tx3g',id:3}),track('clcp','deu',{codec:'c608',id:4}),
    track('soun','```',{chapters:[3],id:5,name:'Italian track?'}));
  assert.deepEqual(parseMp4Tracks(head).map(x=>[x.type,x.language,x.forced]),[
    ['subtitle','it-it',true],['subtitle','deu',false],['audio','und',false]
  ]);
});

test('MP4 recognizes a moov range after large mdat without looking inside it',()=>{
  const len=2**33+513;
  const head=join(ftyp,wide('mdat',len),box('moov',track('soun','ita')));
  const tail=join(box('free','abcd'),box('moov',track('soun','eng')));
  const offset=ftyp.length+len;
  assert.deepEqual(locateMoov(head,offset+tail.length),{offset,size:null});
  assert.equal(parseMp4Tracks(head),null);
  assert.equal(parseMp4Tracks(tail)[0].language,'eng');
  assert.deepEqual(locateMoov(tail.subarray(0,20),tail.length),{offset:12,size:tail.length-12});
  assert.equal(locateMoov(head,offset),null);
  assert.equal(locateMoov(head,offset-100),null);
});

test('MP4 handles large-size moov and rejects missing bytes or broken boundaries',()=>{
  const body=track('soun','ita',{v:1});
  const bytes=join(ftyp,wide('moov',16+body.length),body);
  assert.equal(parseMp4Tracks(bytes)[0].language,'ita');
  for(let n=0;n<bytes.length;n++) assert.equal(parseMp4Tracks(bytes.subarray(0,n)),null);
  assert.equal(parseMp4Tracks(join(ftyp,box('moov',body,u32(2),'trak'))),null);
  assert.equal(parseMp4Tracks(file(box('trak',box('mdia',box('hdlr','bad'))))),null);
  assert.equal(locateMoov(join(ftyp,u32(0),'mdat',box('moov',body))),null);
  assert.equal(locateMoov(join(ftyp,wide('mdat',2**53)),Number.MAX_SAFE_INTEGER),null);
  assert.equal(parseMp4Tracks(Buffer.from('fake moov trak hdlr soun ita')),null);
});

function largeTrack(handler,lang,id,codec='mp4a') {
  // A variable-size sample table and a separate chunk offset table, both
  // larger than a single request. Neither is needed to identify the language.
  const entries = Buffer.alloc(4*270000);
  const tables=[box('stsz',u32(0),u32(0),u32(270000),entries),
    box('stco',u32(0),u32(32000),entries.subarray(0,32000*4))];
  return track(handler,lang,{id,codec,tables});
}

test('sparse MP4 inspects all tracks in a large fast-start moov without touching mdat',async()=>{
  const front=file(largeTrack('vide','ita',1,'avc1'),largeTrack('soun','deu',2,'ec-3'),
    largeTrack('soun','eng',3),track('sbtl','ita',{id:4,codec:'tx3g',flags:0x80000000}));
  const head=front.subarray(0,65536), calls=[];
  const result=await parseMp4Sparse(head,front.length+2**34,async (offset,size)=>{
    calls.push({offset,size});
    return front.subarray(offset,offset+size);
  });
  assert.deepEqual(result,parseMp4Tracks(front));
  assert.deepEqual(result.map(x=>[x.language,x.forced]),[['deu',false],['eng',false],['ita',true]]);
  assert.ok(calls.length>0 && calls.length<=4);
  assert.ok(calls.every(({offset,size})=>offset>=head.length && size<=65536 && offset+size<=front.length));
});

test('sparse MP4 can jump over a 64-bit mdat and read a large tail moov, ignoring forged tracks in mdat',async()=>{
  const mdatSize=2**34+128, end=ftyp.length+mdatSize;
  const head=join(ftyp,wide('mdat',mdatSize),box('moov',track('soun','ita')));
  const tail=box('moov',largeTrack('vide','und',1,'avc1'),largeTrack('soun','deu',2),
    track('sbtl','eng',{id:3,codec:'tx3g'}));
  const calls=[];
  const result=await parseMp4Sparse(head,end+tail.length,async (offset,size)=>{
    calls.push({offset,size});
    return tail.subarray(offset-end,offset-end+size);
  });
  assert.deepEqual(result,parseMp4Tracks(tail));
  assert.deepEqual(result.map(x=>x.language),['deu','eng']);
  assert.ok(calls.length>0 && calls.length<=4);
  assert.ok(calls.every(({offset,size})=>offset>=end && size<=65536 && offset+size<=end+tail.length));
});

test('sparse MP4 never reports partial tracks, honours lower limits and caps reads at four',async()=>{
  const pad=box('free',Buffer.alloc(70000));
  const data=file(track('soun','eng'),pad,pad,pad,pad,pad,track('soun','ita',{id:2}));
  for (const limit of [0,1,2,4,50]) {
    const calls=[];
    const result=await parseMp4Sparse(data.subarray(0,1024),data.length,async (p,n)=>{
      calls.push(n);
      return data.subarray(p,p+n);
    },limit);
    assert.equal(result,null);
    assert.equal(calls.length,Math.min(limit,4));
    assert.ok(calls.every(n=>n>0 && n<=65536));
  }
});

test('sparse MP4 skips unnecessary requests and rejects invalid boxes, short ranges and errors',async()=>{
  let calls=0;
  const bytes=file(track('soun','ita'));
  const stop=async()=>{calls++; throw Error('unavailable');};
  assert.deepEqual(await parseMp4Sparse(bytes,bytes.length,stop,0),parseMp4Tracks(bytes));
  for (const bad of [join(ftyp,u32(7),'moov'),join(ftyp,u32(2048),'moov',u32(2),'trak'),
    join(ftyp,u32(4097),'mdat'),Buffer.from('error')]){
    assert.equal(await parseMp4Sparse(bad,4096,stop),null);
  }
  assert.equal(calls,0);
  const head=bytes.subarray(0,42);
  assert.equal(await parseMp4Sparse(head,bytes.length,stop),null);
  assert.equal(calls,1);
  assert.equal(await parseMp4Sparse(head,bytes.length,async(p,n)=>bytes.subarray(p,p+n-1)),null);
  for (let n=ftyp.length+8;n<bytes.length;n++) {
    const from=async(p,len)=>bytes.subarray(p,p+len);
    assert.deepEqual(await parseMp4Sparse(bytes.subarray(0,n),bytes.length,from),parseMp4Tracks(bytes));
  }
});
