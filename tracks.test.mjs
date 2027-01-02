import test from 'node:test';
import assert from 'node:assert/strict';
import worker,{sourceCatalog,verifyRelease} from './index.mjs';
import {inspectFile,languageSummary,trackLabels,selectFile,selectionConflict} from './tracks.mjs';

const key='dummy-api-credential';
const env={...Object.fromEntries(sourceCatalog().publicSources.map(x=>['ENABLE_'+x.name.toUpperCase(),'false'])),
  ENABLE_TRACK_PROBE:'true',TORBOX_SEARCH_API_KEY:key,DEEPSEARCH_TOKEN:'private',
  ENABLE_KNABEN:'true',MAX_QUERIES:'1',ENABLE_TVMAZE:'false',OFFICIAL_IN_STREAMS:'false'};
const url='https://test.invalid/private/stream/series/tt1234567:1:1.json';
const file={id:0,short_name:'Test.Show.S01E01.MIX.mkv',size:9000000};
const hash='f'.repeat(40);
const torrent={id:15,hash,files:[file],download_present:true,download_finished:true};
const link='https://edge.ceur.tb-cdn.st/test?token=private-cdn';
const json=data=>Response.json({success:true,data});
function ebml(id,...parts){
  const data=Buffer.concat(parts.map(p=>Buffer.from(p)));
  return Buffer.concat([Buffer.from(id,'hex'),Buffer.of(128+data.length),data]);
}
const track=(type,lang)=>ebml('ae',ebml('83',[type]),ebml('86',type===2?'A_AAC':'S_TEXT/UTF8'),ebml('22b59c',lang));
const header=Buffer.concat([ebml('1a45dfa3',ebml('4282','matroska')),Buffer.from('18538067ff','hex'),
  ebml('1654ae6b',track(2,'ger'),track(17,'ita')),Buffer.alloc(65536)]).subarray(0,65536);

async function fixture(t,items,hashes,options={}){
  const calls=[];
  t.mock.method(globalThis,'fetch',async(input,opt={})=>{
    const u=new URL(input);
    calls.push({u,opt});
    if(u.hostname==='v3-cinemeta.strem.io')return Response.json({meta:{name:'Test Show'}});
    if(u.hostname==='api.knaben.org')return Response.json({hits:hashes.map(hash=>({hash,title:'Test.Show.S01E01.1080p.ITA.MULTI'}))});
    if(u.pathname.endsWith('/mylist'))return json(items);
    if(u.pathname.endsWith('/requestdl'))return json(link);
    if(u.href===link)return new Response(header,{status:206,headers:{'content-range':'bytes 0-65535/9000000'}});
    return Response.json({});
  });
  const reply=await worker.fetch(new Request(url),{...env,...options});
  const body=await reply.json();
  return {calls,reply,body,streams:body.streams};
}
test('real Worker path checks only completed matches, reads one bounded range and keeps secrets private',async t=>{
  const stalled={...torrent,hash:'b'.repeat(40),download_finished:false,files:null};
  const {calls,streams,reply,body}=await fixture(t,[torrent,stalled],[hash,stalled.hash]);
  assert.equal(streams.length,2);
  assert.equal(reply.headers.get('x-deepsearch-tracks'),'verified-1');
  const media=calls.filter(c=>c.u.hostname==='api.torbox.app'||c.u.href===link);
  assert.deepEqual(media.map(c=>c.u.pathname),['/v1/api/torrents/mylist','/v1/api/torrents/requestdl','/test']);
  assert.ok(media.every(c=>c.opt.redirect==='manual'&&!c.opt.method));
  assert.equal(media[0].opt.headers.Authorization,'Bearer '+key);
  assert.equal(media[1].u.searchParams.get('file_id'),'0');
  assert.equal(media[1].u.searchParams.get('torrent_id'),'15');
  assert.equal(media[1].u.searchParams.get('token'),key);
  assert.equal(media[2].opt.headers.Range,'bytes=0-65535');
  assert.ok(!JSON.stringify(media[2].opt).includes(key));
  const result=streams.find(x=>x.infoHash===hash);
  assert.match(result.description,/🇩🇪/);
  assert.doesNotMatch(result.description,/🇮🇹/);
  assert.doesNotMatch(result.behaviorHints.filename,/ITA|MULTI/);
  assert.deepEqual(result.behaviorHints.deepSearchTracks,{audio:['de'],subtitles:['it'],forced:[],commentary:[]});
  assert.equal(result.behaviorHints.indexer,'Knaben · Sub IT');
  assert.ok(!streams.find(x=>x.infoHash===stalled.hash).behaviorHints.deepSearchTracks);
  assert.doesNotMatch(JSON.stringify(body),/private-cdn|dummy-api|tb-cdn|torrent_id|short_name/);
});
test('forced subtitles, commentary and unknown language are never inferred as a full Italian track',()=>{
  const info=languageSummary([{type:'audio',language:'ita',name:'Commento del regista'},
    {type:'audio',language:'und',name:'ITA?'},{type:'subtitle',language:'it-IT',name:'Forzati'},
    {type:'subtitle',language:'ita',forced:true},{type:'subtitle',language:'eng'}]);
  assert.deepEqual(info,{audio:['und'],commentary:['it'],forced:['it'],subtitles:['en']});
  assert.equal(trackLabels(info,'Test').indexer,'Test · Sub EN');
  assert.doesNotMatch(trackLabels(info,'Test').text,/🇮🇹|Sub IT/);
  assert.match(trackLabels(languageSummary([{type:'audio',language:'it-IT'}]),'Test').text,/🇮🇹/);
});
test('track tags stay separate from commentary, forced signs, disabled and external tracks',()=>{
  const summary=languageSummary([
    {type:'audio',language:' en_GB '},
    {type:'audio',language:'ITA',name:'Italiano_Commenti_audio'},
    {type:'subtitle',language:'it_IT',name:'Italiano_Solo_Scritte'},
    {type:'subtitle',language:'it',name:'ITA.Signs/Songs'},
    {type:'subtitle',language:'ita',name:'ITA.Cartelli.e.canzoni'},
    {type:'subtitle',language:'ita',name:'Director’s commentary'},
    {type:'subtitle',language:'ita',commentary:true},
    {type:'audio',language:'it',enabled:false},
    {type:'subtitle',language:'it',isExternal:true},
    {type:'subtitle',language:'eng',name:'English.Non-Forced.SDH'}
  ]);
  assert.deepEqual(summary,{audio:['en'],subtitles:['en'],forced:['it'],commentary:['it']});
  const labels=trackLabels(summary,'Test');
  assert.doesNotMatch(labels.text,/🇮🇹|Sub IT/);
  assert.equal(labels.indexer,'Test · Sub EN');
});
test('descriptive audio stays visible without promising a regular dub or generating a flag',()=>{
  const asAudio=name=>({type:'audio',language:'ita',name});
  for(const name of ['Audiodescrizione','Audio_descritto','Audio.descrittivo','Audio-Description',
    'Italiano (AD)','Italiano [ad]','English Descriptive Audio','Per non vedenti','DVS','Visually impaired']){
    const info=languageSummary([
      asAudio(name),asAudio('Commento del regista'),
      {type:'audio',language:'eng',name:'Original'},
      {type:'subtitle',language:'ita',name:'Italiano SDH'}
    ],2700);
    assert.deepEqual(info,{
      audio:['en'],subtitles:['it'],forced:[],commentary:['it'],descriptive:['it'],durationSeconds:2700
    },name);
    assert.deepEqual(trackLabels(info,'Test'),{
      text:'Audio EN · Sub IT · AD IT · Commento IT 🇬🇧',indexer:'Test · Sub IT'
    });
  }
});
test('separate main audio survives accessible alternatives, commentary and unknown language tags',()=>{
  const summary=languageSummary([
    {type:'audio',language:'ita',name:'Italiano ad alta qualità'},
    {type:'audio',language:'ita',visualImpaired:true},
    {type:'audio',language:'ita',name:'AD'},
    {type:'audio',language:'eng',name:'No padding'},
    {type:'audio',language:'eng',visualImpaired:true,commentary:true},
    {type:'audio',language:'fra',visualImpaired:true,disabled:true},
    {type:'audio',language:'deu',name:'Audiodescrizione',external:true},
    {type:'audio',name:'English Audio Description'}
  ]);
  assert.deepEqual(summary,{
    audio:['it','en'],subtitles:[],forced:[],commentary:['en'],descriptive:['it','und']
  });
  assert.match(trackLabels(summary).text,/🇮🇹🇬🇧/);
  const ad=languageSummary([{type:'audio',language:'ita',visualImpaired:true}]);
  assert.equal(trackLabels(ad).text,'Audio — · AD IT');
});
test('recover explicit language names and regional tags, never infer from a name alone',()=>{
  const summary=languageSummary([
    {type:'audio',language:'Italiano'},
    {type:'audio',language:'Italian'},
    {type:'audio',language:'IT_it'},
    {type:'audio',language:'English'},
    {type:'audio',name:'Italiano'},
    {type:'subtitle',language:'it-IT',name:'Italiano_non_forzati'},
    {type:'subtitle',language:'en',name:'Full SDH'}
  ]);
  assert.deepEqual(summary,{audio:['it','en','und'],subtitles:['it','en'],forced:[],commentary:[]});
});
test('file selection rejects ambiguous packs, samples, unfinished files and other episodes',()=>{
  const sibling={...file,id:1,short_name:'Test.Show.S01E02.mkv'};
  const sample={...file,id:2,short_name:'Test.Show.S01E01.sample.mkv'};
  const pick=(files,row={hash})=>selectFile({...torrent,files},row,n=>n.includes('S01E01'));
  assert.ok(!pick([sibling,sample]));
  assert.ok(!pick([file,{...file,id:5}]));
  assert.ok(!pick([file,sibling],{hash,fileIdx:1}));
  assert.equal(pick([file,sibling,sample]).file.id,0);
  assert.ok(!selectFile({...torrent,download_present:false},{hash},()=>true));
});

test('movie releases and actual library files reject episode codes outside the title',()=>{
  const movie={type:'movie',aliases:['Example'],year:1968};
  const conflict=(name,target=movie)=>selectionConflict({...torrent,files:[{id:0,name}]},{hash},target);
  for(const name of ['Example.1968.S01E02.mkv','Example.1968.1x02.mkv','Example_1968_Stagione_1_Episodio_2.mkv',
    'Example.1968.Season.1.Ep.2.mkv','[S01E02] Example.1968.mkv','Example.1968.S01E01E02.mkv']){
    assert.equal(verifyRelease({title:name},movie),null,name);
    assert.equal(conflict(name),true,name);
  }
  for(const title of ['Example.1968.2x265.mkv','Example.1968.2x1.mkv','Example.1968.1920x1080.mkv']){
    assert.ok(verifyRelease({title},movie),title);
    assert.equal(conflict(title),false,title);
  }
  for(const alias of ['2001 A Space Odyssey','Example 1x02']){
    const target={...movie,aliases:[alias]};
    const title=alias+'.1968.1080p.mkv';
    assert.ok(verifyRelease({title},target));
    assert.equal(conflict(title,target),false);
  }
});

test('unambiguous bracketed movie years catch a different film even if the index supplied the right title',()=>{
  const movie={type:'movie',aliases:['La notte dei morti viventi','Night of the Living Dead'],year:1968};
  const conflict=(files,fileIdx,target=movie)=>selectionConflict({...torrent,files:files.map((name,id)=>({id,name}))},{hash,fileIdx},target);
  const wrong='(2002) 28 Giorni Dopo - 28 Days Later.mkv', right='La notte dei morti viventi.1968.mkv';
  assert.ok(conflict([wrong]));
  assert.ok(conflict(['[2002] 28 Days Later.mkv']));
  assert.ok(conflict([right,wrong],1));
  assert.equal(conflict([right,wrong]),false);
  assert.equal(conflict([right,wrong],0),false);
  for(const name of [right,'(1968) La notte dei morti viventi.mkv','(2002) Restauro.mkv',
    '(2002) Night of the Living Dead (1968).mkv','Example.1968/(2002) Release.mkv',
    '2002.01.01.mkv','Unknown.2002.mkv','[2002-02-01] Release.mkv']){
    assert.equal(conflict([name]),false,name);
  }
  assert.equal(conflict(['(2001) A Space Odyssey.mkv'],undefined,{...movie,aliases:['2001 A Space Odyssey']}),false);
});

test('library checks handle Italian episode filenames even without duration or audio metadata',()=>{
  const target={type:'series',aliases:['Example'],season:1,episode:2,year:2022};
  const conflict=(name,t=target)=>selectionConflict({...torrent,files:[{name,id:0}]},{hash},t);
  for(const ep of ['Stagione.1.Episodio.3','Stagione 2 Puntata 2','Season_1_EP_3','1x03','S01E03']){
    assert.ok(conflict('Example.'+ep+'.mkv'),ep);
  }
  assert.equal(conflict('Example.Stagione.1.Puntata.2.2001.A.Space.Odyssey.mkv'),false);
  assert.equal(conflict('Example.Stagione.2.Puntata.2.mkv',{...target,imdb:'tt0887984'}),false);
});
test('only matching library hashes can trigger a read and the inspection can be switched off',async t=>{
  const {streams,calls}=await fixture(t,[torrent],['a'.repeat(40)]);
  assert.equal(streams.length,1);
  assert.ok(!calls.some(c=>c.u.pathname.endsWith('/requestdl')));
  calls.length=0;
  const r=await worker.fetch(new Request(url),{...env,ENABLE_TRACK_PROBE:'false'});
  assert.equal(r.headers.get('x-deepsearch-tracks'),'off');
  assert.ok(!calls.some(c=>c.u.hostname==='api.torbox.app'));
});
test('declines foreign hosts, redirects, unbounded and inconsistent ranges',async t=>{
  let dest=link, response;
  const seen=[];
  t.mock.method(globalThis,'fetch',async input=>{
    if(new URL(input).hostname==='api.torbox.app')return json(dest);
    seen.push(input);return response;
  });
  const check=()=>inspectFile({id:15,file},key,new AbortController().signal);
  for(dest of ['https://edge.tb-cdn.st.invalid/','https://user@edge.tb-cdn.st/','http://cdn.torbox.app/','https://edge.tb-cdn.st:8443/']){
    await assert.rejects(check(),/cdn/);
  }
  assert.equal(seen.length,0);
  dest=link;
  for(response of [new Response('Ignored range'),Response.redirect('https://invalid.example/'),
    new Response(header,{status:206,headers:{'content-range':'bytes 1-65536/9000000'}}),
    new Response(header.slice(1),{status:206,headers:{'content-range':'bytes 0-65535/9000000'}})]){
    await assert.rejects(check(),/range/);
  }
  assert.ok(seen.every(s=>s===link));
});
test('inspection is bounded per request',async t=>{
  const hashes=['2','3','4','5'].map(x=>x.repeat(40));
  const {calls,streams}=await fixture(t,hashes.map((hash,i)=>({...torrent,id:i+100,hash})),hashes);
  assert.equal(streams.length,4);
  assert.equal(calls.filter(x=>x.u.href===link).length,2);
  assert.equal(streams.filter(x=>x.behaviorHints.deepSearchTracks).length,2);
});
