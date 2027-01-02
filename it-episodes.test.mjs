import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRelease,aggregate} from './index.mjs';

const pilot={type:'series',aliases:['Test Show'],season:1,episode:1,year:2026,runtimeMinutes:62};
const accept=(suffix,target=pilot)=>Boolean(verifyRelease({title:target.aliases[0]+' '+suffix},target));

test('a language or quality tag cannot hide an older release before the episode',()=>{
  for(const s of ['ITA 2001 S01E01','WEB-DL 2001 1080p 1x01','ITA (2001) Stagione 1 Episodio 1',
    '1080p.ITA.2001.S01EP01','ITA_2001_ENG_S01_E01','2001 S01E01'])
    assert.equal(accept(s),false,s);
  assert.equal(verifyRelease({title:'[S01E01] Test Show 2001 ITA'},pilot),null);
  assert.ok(accept('ITA 2026 S01E01'));
  assert.ok(accept('ITA 2027 S01E01',{...pilot,airedDate:'2027-01-03'}));
  assert.ok(accept('ITA 2001 S01E01',{...pilot,year:undefined}));
});

test('retain years in titles and episode names, dimensions, codecs and valid dates',()=>{
  assert.ok(accept('ITA S01E01',{...pilot,aliases:['Test Show 1999','Test Show']}));
  for(const s of ['S01E01 2001 Odissea nello spazio','1x01 1984 ITA','ITA 1920 x 1080 S01E01',
    'S01E01 1920x1080','S01E01-1080p','S01E01 x265 10bit','S01E01 A 2 passi da casa',
    'S01E01 Al 24 di dicembre','Stagione 1 Episodio 1 A 30 anni','S01E01 2026.12.25 ITA'])
    assert.ok(accept(s,{...pilot,airedDate:'2026-12-25'}),s);
});

test('distinguish Italian ranges and conflicting episode labels from redundant labels',()=>{
  for(const s of ['S01E01 al 03','1x01 a 03 ITA','S01_E01_al_3_1080p','Stagione 1 Episodio 1 al 3',
    'S01E01 a E02','S01E01 al Episodio 3','S01E01 Episodio 2','S01E01.Puntata.3',
    '1x01 - Episode 02','S01E01-02','S01E01 E02'])
    assert.equal(accept(s),false,s);
  for(const s of ['S01E01 Episodio 1','1x01.Puntata.01','S01E01.Episode.001.ITA','S01E01 Episode 2001'])
    assert.ok(accept(s),s);
});

test('a misleading 4K tag cannot displace the sole eligible Italian episode',()=>{
  const rows=['ITA 2001 S01E01 2160p REMUX','S01E01 al 03 ITA 2160p REMUX',
    'S01E01 Episodio 3 2160p ITA','S01E01 ITA 1080p'].map((s,i)=>({
       title:'Test Show '+s,hash:String(i+1).repeat(40),source:'Fixture',durationSeconds:3720
    }));
  for(const input of [rows,[...rows].reverse()])
    assert.deepEqual(aggregate(input,pilot,{RESULT_LIMIT:1}).map(x=>x.title),[rows[3].title]);
});
