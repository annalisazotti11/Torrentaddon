import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync, gzipSync} from 'node:zlib';
import {parseCaptions,renderSrt} from './caption-codec.mjs';
import {englishSource} from './caption-source.mjs';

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

test('ZIP chooses a compatible episode before inflating and rejects unresolved ties',()=>{
  const rank=path=>/S01E03/i.test(path)?2:/S01E\d+|forced/i.test(path)?false:1;
  const wrong=['Serie.S01E02.eng.srt',srt('Wrong')];
  const plain=['Serie.en.srt',srt('Ambiguous')];
  const right=['S01E03\\subtitles.en.srt',srt('Correct')];
  const other=['Serie.S01E03.en.srt',srt('Other cut')];
  for (const files of [[wrong,plain,right],[right,plain,wrong],[wrong,right]]) {
    assert.deepEqual(parseCaptions(archive(files),rank),one('Correct'));
  }
  for(const files of [[wrong],[wrong,plain],[right,other],[wrong,['Film.forced.eng.srt',srt('Signs')]]]){
    assert.throws(()=>parseCaptions(archive(files),rank));
  }
  assert.deepEqual(parseCaptions(archive([wrong,right])),one('Wrong'));
  assert.deepEqual(parseCaptions(archive([['Film.en.srt',srt('Hello')]]),()=>true),one('Hello'));
  assert.throws(()=>parseCaptions(archive([right]),async()=>false));
  assert.deepEqual(parseCaptions(gzipSync(srt('Hello')),()=>false),one('Hello'));
});

test('ZIP distinguishes explicit language suffixes from an English directory or title',()=>{
  const wrong=['English/Example.S01E02.it.srt',srt('Wrong')];
  const right=['English/Example.S01E02.en-US.srt',srt('Right')];
  assert.deepEqual(parseCaptions(archive([wrong,right]),()=>2),one('Right'));
  assert.throws(()=>parseCaptions(archive([wrong]),()=>2));
});

test('the English source checks Italian episode names inside a shared season folder',async t=>{
  const cdn='https://subs3.strem.io/en/download/subencoding-stremio-utf8/src-api/file/42';
  const meta='https://opensubtitles-v3.strem.io/subtitles/series/tt1234567:1:2.json';
  const listing={subtitles:[{lang:'eng',subtitleFileName:'Show.S01E02',url:cdn}]};
  const data=archive([
    ['Show.S01.Complete/Show.Stagione.1.Puntata.3.en.srt',srt('Wrong episode')],
    ['Show.S01.Complete/Show.Stagione.1.Puntata.2.en.srt',srt('Correct')]
  ]);
  const calls=[];
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url);
    if(url===meta)return Response.json(listing);
    if(url===cdn)return new Response(data);
    throw new Error('unexpected request');
  });
  assert.deepEqual(await englishSource('series','tt1234567:1:2'),{state:'available',cues:one('Correct')});
  assert.deepEqual(calls,[meta,cdn]);
});

test('rejects a timeline that restarts while preserving overlaps and simultaneous speakers',()=>{
  const subtitle=(start,end,text)=>'00:'+start+'.000 --> 00:'+end+'.000\n'+text;
  const entries=[subtitle('02:01','02:05','One'),subtitle('02:01','02:03','Two'),subtitle('02:02','02:06','Three')];
  assert.deepEqual(parseCaptions(Buffer.from(entries.join('\n\n'))).map(c=>c.start),[121000,121000,122000]);
  assert.throws(()=>parseCaptions(Buffer.from([...entries,subtitle('00:02','00:07','Different cut')].join('\n\n'))));
});

test('balanced Italian wrapping avoids one-word tails and preserves separate speakers',()=>{
  const prose='L’ amica è arrivata per il colloquio delle sei.';
  const dialogue='- A che ora arrivi?\n- Fra mezz’ ora.';
  const times=[{start:145,end:3440,text:prose},{start:3210,end:5800,text:dialogue}];
  const result=parseCaptions(Buffer.from(renderSrt(times)));
  const lines=result[0].text.split('\n');
  assert.equal(lines.length,2);
  assert.ok(lines.every(line=>line.length<=42&&line.length>=15));
  assert.equal(lines.join(' '),'L’amica è arrivata per il colloquio delle sei.');
  assert.equal(result[1].text,'- A che ora arrivi?\n- Fra mezz’ora.');
  assert.deepEqual(result.map(c=>[c.start,c.end]),[[145,3440],[3210,5800]]);
});
