import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync, gzipSync} from 'node:zlib';
import {parseCaptions,renderSrt} from './caption-codec.mjs';

const srt = text => Buffer.from('1\r\n00:00:01,001 --> 00:00:03,542\r\n'+text+'\r\n');
const one = text => [{start:1001,end:3542,text}];

// Synthetic ZIP with interchangeable stored and raw-DEFLATE payloads.
function archive(entries) {
  const local=[], central=[];
  let offset=0;
  for (const [file,plain,method=8] of entries) {
    const name=Buffer.from(file);
    const data=method===8 ? deflateRawSync(plain) : plain;
    let crc=0xffffffff;
    for (const b of plain) {
      crc^=b;
      for(let i=0;i<8;i++) crc=crc&1 ? (crc>>>1)^0xedb88320 : crc>>>1;
    }
    const header=Buffer.alloc(30), index=Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(method,8);
    header.writeUInt32LE((~crc)>>>0,14);
    header.writeUInt32LE(data.length,18);
    header.writeUInt32LE(plain.length,22);
    header.writeUInt16LE(name.length,26);
    index.writeUInt32LE(0x02014b50);
    header.copy(index,6,4);
    index.writeUInt32LE(offset,42);
    local.push(header,name,data);
    central.push(index,name);
    offset+=header.length+name.length+data.length;
  }
  const end=Buffer.alloc(22), dir=Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length,8);
  end.writeUInt16LE(entries.length,10);
  end.writeUInt32LE(dir.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,dir,end]);
}

test('SRT keeps exact overlapping times and multiline text but drops credits, markup and controls',()=>{
  const text=[
    '\ufeff1','00:00:00,000 --> 00:00:01,007','<i>Subtitles by Example</i>','',
    '2','00:00:02,003 --> 00:00:03,045','{\\an8}<b>One</b> &amp; two\u202e',
    '&lt;i&gt;Three&lt;/i&gt;\x00<script>skip()</script>','',
    '3','00:00:03,042 --> 00:00:05,601','Four&#33;','',
    '4','00:00:05,606 --> 00:00:06,602','<i> </i>'
  ].join('\r\n');
  assert.deepEqual(parseCaptions(Buffer.from(text)),[
    {start:2003,end:3045,text:'One & two\nThree'},{start:3042,end:5601,text:'Four!'}
  ]);
});

test('WebVTT ignores comments, metadata and styles and reads short and long timecodes',()=>{
  const vtt = Buffer.from([
    'WEBVTT - sample','Language: en','','NOTE comment','More','',
    'STYLE','::cue {color:red}','','cue-name',
    '00:01.001 --> 00:03.542 align:start position:10%','<v Speaker><c.red>Good\nmorning.</c>','',
    '01:02:03.004 --> 01:02:04.500','<00:00:01.000>Next.'
  ].join('\n'));
  const expected=[...one('Good\nmorning.'),{start:3723004,end:3724500,text:'Next.'}];
  for (const data of [vtt,gzipSync(vtt)]) assert.deepEqual(parseCaptions(data),expected);
  assert.deepEqual(parseCaptions(gzipSync(srt('Hello'))),one('Hello'));
});

test('ZIP chooses the first English SRT regardless of unrelated entries and handles byte offsets',()=>{
  const files=archive([
    ['readme.txt',Buffer.from('ignore')],['Film.it.srt',srt('Ciao')],
    ['folder/Film.en-US.srt',srt('Hello')],['Film.English.srt',srt('Later')]
  ]);
  assert.deepEqual(parseCaptions(Buffer.concat([Buffer.of(1),files]).subarray(1)),one('Hello'));
  assert.deepEqual(parseCaptions(archive([['Film.S01E02.srt',srt('One'),0]])),one('One'));
});

test('ambiguous, non-English, damaged, encrypted and overlarge archives are rejected',()=>{
  const file=archive([['a.eng.srt',srt('Hi'),0]]);
  const broken=Buffer.from(file);
  broken[42]^=1;
  const encrypted=Buffer.from(file);
  encrypted[6]=1;
  encrypted[encrypted.readUInt32LE(encrypted.length-6)+8]=1;
  const large=Buffer.from(file);
  large.writeUInt32LE(2097153,large.readUInt32LE(large.length-6)+24);
  for(const bytes of [
    archive([['../eng.srt',srt('Secret')]]), archive([['a.it.srt',srt('Italiano')]]),
    archive([['a.srt',srt('One')],['b.srt',srt('Two')]]),
    archive([['a.en.srt',srt('Unsupported'),12]]), archive([['en.srt',gzipSync(srt('Nested'))]]),
    broken,encrypted,large,file.subarray(0,-2),Buffer.of(80,75),gzipSync(Buffer.alloc(2097153))
  ]) assert.throws(()=>parseCaptions(bytes));
});

test('Italian output preserves milliseconds, wraps text and cannot inject a new cue',()=>{
  const input=[
    ...one('Sottotitoli a cura di Esempio'),
    {start:999,end:3600005,text:'<i>"L\' acqua e un po\' di tè !"</i> ...'},
    {start:3600005,end:3700612,text:'Per oggi abbiamo già completato tutto il lavoro, ci vediamo domani.'},
    {start:3700612,end:3701999,text:'- Sì!\n- C\'è tempo.\n\n00:00:00,000 --> 00:00:30,000'}
  ];
  const output=renderSrt(input);
  assert.match(output,/^1\r\n00:00:00,999 --> 01:00:00,005\r\n«L’acqua e un po’ di tè!»…/);
  assert.equal(output.match(/-->/g).length,3);
  assert.doesNotMatch(output,/(?<!\r)\n/);
  assert.ok(output.split('\r\n').every(line=>line.length<=42));
  assert.deepEqual(parseCaptions(Buffer.from(output)).map(({start,end})=>[start,end]),
    input.slice(1).map(({start,end})=>[start,end]));
  assert.match(input[1].text,/<i>/);
});

test('invalid input, nonsensical timestamps and excessive lengths cannot produce subtitles',()=>{
  for (const data of [
    '', 'https://example.invalid/example.srt',null,Buffer.alloc(0),Buffer.alloc(2097153),
    Buffer.from('00:01:61,000 --> 00:02:04,000\nBad'),
    Buffer.from('00:01.000 --> 00:01.000\nNo duration'),
    Buffer.from('00:04.500 --> 00:01.000\nReversed'),
    srt('<b></b>'),srt('x'.repeat(1201)),srt('Downloaded from https://example.invalid'),
    Buffer.concat([srt('abc'),Buffer.of(255)])
  ]) assert.throws(()=>parseCaptions(data));
  for (const cues of [null,[],one(''),one('x'.repeat(1201)),Array(6001).fill(one('ok')[0]),
    [{start:-1,end:50,text:'x'}],[{start:0.1,end:50,text:'x'}],[{start:1,end:1,text:'x'}]]) {
    assert.throws(()=>renderSrt(cues));
  }
});
