import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMatroskaTracks} from './matroska.mjs';
import {parseMp4Tracks,parseMp4Sparse} from './mp4.mjs';
import {beginInspection,languageSummary,selectFile,trackLabels} from './tracks.mjs';

const join=(...parts)=>Buffer.concat(parts.map(p=>Buffer.isBuffer(p)?p:Buffer.from(p)));
function ebml(id,...parts){
  const b=join(...parts);
  assert.ok(b.length<127);
  return join(Buffer.from(id,'hex'),Buffer.of(128+b.length),b);
}
const mkv=(...rows)=>join(ebml('1a45dfa3',ebml('4282','matroska')),
  Buffer.from('18538067ff','hex'),ebml('1654ae6b',...rows));
const field=(type,codec,lang,...rest)=>ebml('ae',ebml('83',[type]),ebml('86',codec),ebml('22b59c',lang),...rest);
const audio=(lang,...more)=>field(2,'A_AAC',lang,...more);
const subs=lang=>field(17,'S_TEXT/UTF8',lang);
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
const box=(type,...parts)=>{const b=join(...parts); return join(u32(b.length+8),type,b);};
function movTrack(raw,{handler='soun',owner='mhlr',tag='',codec='mp4a',name='SoundHandler'}={}){
  const md=Buffer.alloc(24);
  md.writeUInt16BE(raw,20);
  return box('trak',box('mdia',box('mdhd',md),
    box('hdlr',u32(0),owner,handler,Buffer.alloc(12),Buffer.of(Buffer.byteLength(name)),name),
    ...(tag?[box('elng',u32(0),tag,'\0')]:[]),
    box('minf',box('stbl',box('stsd',u32(0),u32(1),box(codec,Buffer.alloc(24)))))));
}
const mov=(...tracks)=>join(box('ftyp','qt  ',u32(0),'qt  '),box('moov',...tracks));
const noDub=rows=>assert.doesNotMatch(trackLabels(languageSummary(rows)).text,/🇮🇹/);

test('Matroska recovers padded locales without borrowing the subtitle or overriding BCP47',()=>{
  const read=(...tracks)=>languageSummary(parseMatroskaTracks(mkv(...tracks)));
  for(const tag of [' it_IT ','ita_CH',' ITA ','it_380']){
    assert.deepEqual(read(audio(tag),subs('en_GB')).audio,['it']);
  }
  assert.deepEqual(read(audio('eng',ebml('22b59d',' it_IT '))).audio,['it']);
  assert.deepEqual(read(audio('ita',ebml('22b59d','en_US')),subs('it_IT')),{
    audio:['en'],subtitles:['it'],forced:[],commentary:[]
  });
  assert.deepEqual(read(audio('ita',ebml('22b59d','und'))).audio,['und']);
  assert.equal(parseMatroskaTracks(mkv(audio('ita_eng'))),null);
  assert.equal(parseMatroskaTracks(mkv(field(2,'S_TEXT/UTF8','it_IT'))),null);
});

test('QuickTime language 3 requires a Macintosh handler, even in a sparse moov',async()=>{
  const bytes=mov(movTrack(3),movTrack(3,{owner:'\0\0\0\0'}),movTrack(0));
  const rows=parseMp4Tracks(bytes);
  assert.deepEqual(rows.map(t=>t.language),['ita','und','und']);
  assert.equal(rows[0].name,'SoundHandler');
  const sparse=await parseMp4Sparse(bytes.subarray(0,55),bytes.length,async(start,size)=>bytes.subarray(start,start+size));
  assert.deepEqual(rows,sparse);
  assert.deepEqual(languageSummary(sparse).audio,['it','und']);
});

test('QuickTime and MP4 prefer extended tags, separate accessory audio and reject a text codec as audio',()=>{
  const rows=parseMp4Tracks(mov(movTrack(3,{tag:'en_GB'}),
    movTrack(3,{handler:'sbtl',codec:'tx3g'}),
    movTrack(3,{name:'Audiocommento del regista'}),
    movTrack(3,{name:'Descrizione audio'})));
  assert.deepEqual(languageSummary(rows),{audio:['en'],subtitles:['it'],commentary:['it'],forced:[],descriptive:['it']});
  noDub(rows);
  const ita=parseMp4Tracks(mov(movTrack(0x15c7,{owner:'\0\0\0\0',tag:'it_IT'})));
  assert.deepEqual(languageSummary(ita).audio,['it']);
  assert.equal(parseMp4Tracks(mov(movTrack(3,{codec:'tx3g'}))),null);
});

test('compressed commentary labels and AD in brackets cannot supply the main dub',()=>{
  for(const name of ['Audiocommento','Italiano [ad] 5.1','Audio Comments','AudioCommentary','Comentarios del director']){
    noDub([{type:'audio',language:'ita',name}]);
  }
  assert.deepEqual(languageSummary([{type:'audio',language:'ita',name:'Italiano ad alta qualità'}]).audio,['it']);
});

const hash='e087effdba'.repeat(4);
const file=(id,suffix)=>({id,short_name:'Test.Show.'+suffix+'.mov',size:512});
const first=file(0,'S01E01.1080p'),second=file(1,'S01E01.720p'),other=file(2,'S01E02');
const ready={id:1,download_present:true,download_finished:true,files:[first,second,other],hash};
const match=n=>n.includes('S01E01');
test('an explicit unique index can resolve two matching copies without using a sibling or a trailer',()=>{
  for(const files of [[first,second,other],[other,second,first]]){
    const select=fileIdx=>selectFile({...ready,files},{hash,fileIdx},match);
    assert.deepEqual(select(1),{id:ready.id,file:second,multi:true,indexedOnly:true});
    assert.equal(select(0).file,first);
    for(const n of [undefined,2,42])assert.equal(select(n),null);
  }
  assert.equal(selectFile({...ready,files:[first,{...other,id:0}]},{hash,fileIdx:0},match),null);
  assert.equal(selectFile({...ready,files:[first,file(2,'S01E01.Trailer')]},{hash,fileIdx:2},match),null);
});

test('a trailing unindexed or wrong item cannot hide an indexed QuickTime dub from a pending library lookup',async t=>{
  const calls=[];
  const data=mov(movTrack(3));
  const bytes=join(data,Buffer.alloc(512-data.length));
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const u=new URL(url);
    calls.push(u.pathname);
    if(u.pathname.endsWith('/mylist'))return Response.json({data:[ready]});
    if(u.pathname.endsWith('/requestdl')){
      assert.equal(u.searchParams.get('file_id'),'1');
      return Response.json({data:'https://test.tb-cdn.st/fixture'});
    }
    assert.equal(u.pathname,'/fixture');
    assert.equal(opts.headers.Range,'bytes=0-511');
    return new Response(bytes,{status:206,headers:{'content-range':'bytes 0-511/512'}});
  });
  const probe=beginInspection({ENABLE_TRACK_PROBE:'true',TORBOX_TRACKS_API_KEY:'fake'},Date.now()+1500);
  const indexed={title:'Test Show S01E01',hash,fileIdx:1};
  probe.add([indexed,{...indexed,title:'Test Show S01E02'},{...indexed,fileIdx:undefined}],match);
  const result=await probe.finish();
  assert.equal(calls.length,3);
  assert.deepEqual(result.results.get(hash),{
    fileId:1,multi:true,indexedOnly:true,summary:{audio:['it'],subtitles:[],forced:[],commentary:[]}
  });
});

test('the verified dub of one indexed copy is never attached to an unindexed or different copy',async t=>{
  const {search}=await import('./index.mjs');
  const env={MAX_QUERIES:'1',ENABLE_KNABEN:'true',ENABLE_CAULDRON_IT:'false',
    ...Object.fromEntries(['EZTV','YTS','TORLOCK','APIBAY','TORRENTSCSV','TORRENTPROJECT','NYAA',
      'UINDEX','MAGNETZ','BT4G','RARBG','RARBG_SEARCH','BITTORRENTED','LIMETORRENTS','BTDIG','SOLIDTORRENTS']
      .map(id=>['ENABLE_'+id,'false']))};
  const summary={audio:['it'],subtitles:[],forced:[],commentary:[]};
  const result={summary,multi:true,indexedOnly:true,fileId:1};
  const probe={add(){},async finish(){return {results:new Map([[hash,result]])};}};
  const row={hash,title:'Test Show S01E01 1080p',seeders:1};
  t.mock.method(globalThis,'fetch',async()=>Response.json({hits:[row]}));
  for(const fileIdx of [1,undefined,0]){
    row.fileIdx=fileIdx;
    const [s]=await search({type:'series',aliases:['Test Show'],season:1,episode:1},env,Date.now()+2000,probe);
    assert.deepEqual(s.behaviorHints.deepSearchTracks,fileIdx===1?summary:undefined);
  }
});
