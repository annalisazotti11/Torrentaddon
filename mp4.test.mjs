import test from 'node:test';
import assert from 'node:assert/strict';
import {locateMoov,parseMp4Tracks} from './mp4.mjs';

const u32 = n => {const b=Buffer.alloc(4); b.writeUInt32BE(n); return b;};
const join = (...parts) => Buffer.concat(parts.map(p=>typeof p==='string' ? Buffer.from(p) : p));
function box(type,...parts) {
  const body=join(...parts);
  return join(u32(body.length+8),type,body);
}
const wide = (type,size) => join(u32(1),type,u32(Math.floor(size/4294967296)),u32(size%4294967296));
const ftyp = box('ftyp','isom',u32(0),'isom');
const file = (...tracks) => join(ftyp,box('moov',...tracks));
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
        box(codec,Buffer.alloc(8),u32(flags),Buffer.alloc(26)))))));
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
