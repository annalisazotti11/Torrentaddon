import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {decodeCommunityPack as unpack} from './community-pack.mjs';

const encode = (raw,format=2)=>Buffer.concat([Buffer.of(format),deflateRawSync(raw)]).toString('base64');
const make = (tracks,overrides={})=>encode(JSON.stringify({
  names:['Show.S02E01.mkv'],sizes:[1234],sources:['probe'],versions:[1],minors:[1],
  releaseFiles:1,records:[{chapters:false,tracks}],...overrides
}));

test('pack v2 reads a dictionary-dependent DEFLATE fixture and earlier-file reference',()=>{
  // Synthetic, produced independently by Python zlib with wbits=-15 and a preset.
  const packed='AkP2jw6Kj1wrwA1GvWADQ1cDQ73cbFAXEEXQCCwYi+pzDO8i+QWtV4syJAGKJbR2LUYbCrmVjF89pGWB3iFC0oOvQYLcriSoBeIyrE3eWvAQDM4AMaiNRY9TI0ScmpiamVtY6lhamJuZmhAfwXmlOTmoUQyM1VoA';
  assert.throws(()=>inflateRawSync(Buffer.from(packed,'base64').subarray(1)));
  const files=unpack(packed);
  assert.deepEqual(files.map(f=>[f.name,f.size]),[['Example.S01E01.mkv',456789],['Example.S01E02.mkv',987654]]);
  assert.deepEqual(files[0].tracks,[
    {type:'audio',language:'eng',name:'',forced:false,commentary:false},
    {type:'audio',language:'ita',name:'',forced:false,commentary:true},
    {type:'subtitle',language:'ita',name:'',forced:true,commentary:false},
    {type:'subtitle',language:'eng',name:'',forced:false,commentary:false}
  ]);
  assert.deepEqual(files[0].tracks,files[1].tracks);
});

test('only embedded, active audio and subtitles with explicit tags carry language data',()=>{
  const [file]=unpack(make([
    {type:'video',language:'ita'},
    {type:'audio',title:'Italiano'},
    {type:'subtitle',language:'ITA',disabled:true},
    {type:'subtitle',language:'ita',is_external:true},
    {type:'audio',language:'english audio'},
    {type:'subtitle',language:'IT_it',title:'Italiano (SDH)'}
  ],{sizes:[null]}));
  assert.equal(file.size,null);
  assert.deepEqual(file.tracks.map(t=>[t.type,t.language,t.name]),[
    ['audio','und','Italiano'],['audio','und',''],['subtitle','it-it','Italiano (SDH)']
  ]);
});

test('keeps the visual accessibility marker on described community audio only',()=>{
  const [file]=unpack(make([
    {type:'audio',language:'ita',visualImpaired:true},
    {type:'audio',language:'eng',visualImpaired:false},
    {type:'audio',language:'deu',hearingImpaired:true},
    {type:'subtitle',language:'ita',visualImpaired:true}
  ]));
  assert.deepEqual(file.tracks.map(t=>t.visualImpaired),[true,undefined,undefined,undefined]);
  assert.equal(unpack(make([{type:'audio',language:'ita',visualImpaired:'true'}])),null);
});

test('rejects malformed or ambiguous packs without assigning another file’s tracks',()=>{
  const audio={type:'audio',language:'ita'};
  const valid=make([audio]);
  const invalid=[
    null,{},42,valid.slice(0,-4),valid+'!!!',encode('not a valid pack'),encode('[]',3),
    make([audio],{sizes:[]}),make([audio],{sources:['other']}),make([audio],{versions:[3]}),
    make([audio],{names:['\n']}),make([audio],{names:['A'.repeat(1025)]}),
    make([audio],{sizes:[-1]}),make([audio],{minors:[null]}),
    make([audio],{records:[{chapters:false,tracks:0}]}),
    make([audio],{records:[{chapters:false,tracks:5}]}),
    make([audio],{records:[{chapters:false,tracks:-1}]}),
    make([audio],{records:[{chapters:false,tracks:[audio]},{chapters:false,tracks:0}],
      sources:['probe','probe'],sizes:[1,1],names:['a','a'],versions:[1,1],minors:[0,0]}),
    make([null]),make([{type:'other'}]),make([{...audio,commentary:1}]),
    make([{...audio,forced:'false'}]),make([{...audio,title:'bad\0name'}]),
    make([audio,{...audio,index:0}]),make(new Array(257).fill(audio))
  ];
  for (const [i,s] of invalid.entries()) assert.equal(unpack(s),null,'input '+i);
  assert.equal(unpack(valid)[0].tracks[0].language,'ita');
});

test('bounds compressed and inflated input lengths',()=>{
  assert.equal(unpack('A'.repeat(8*1024*1024+4)),null);
  const expanded=make([{type:'audio',language:'ita'}],{padding:'x'.repeat(4*1024*1024)});
  assert.equal(unpack(expanded),null);
});
