import test from 'node:test';
import assert from 'node:assert/strict';
import {localTitles} from './italian-titles.mjs';
import {verifyRelease,aggregate} from './index.mjs';

test('only exact IMDb and media type pairs return aliases',()=>{
  assert.deepEqual(localTitles('tt6468322','series'),['La casa di carta']);
  assert.deepEqual(localTitles('tt0468569','movie'),['Il cavaliere oscuro']);
  assert.deepEqual(localTitles('tt0141842','series'),['I Soprano']);
  for(const id of ['tt0000000','tt6468322:1:1','tt6468322 ','tt6468322/','6468322',null,{},['tt6468322']]){
    assert.deepEqual(localTitles(id,'series'),[]);
  }
  for(const type of ['movie','tv','constructor','Series',undefined])assert.deepEqual(localTitles('tt6468322',type),[]);
});

test('caller changes cannot contaminate the next lookup',()=>{
  const titles=localTitles('tt7278862','series');
  titles[0]='Corrupted';
  titles.push('Foreign');
  assert.deepEqual(localTitles('tt7278862','series'),['L’amica geniale']);
});

test('localized Harry Potter series still needs a single matching episode and a consistent year',()=>{
  const name='Harry Potter e la pietra filosofale';
  assert.deepEqual(localTitles('tt13918446','series'),[name]);
  assert.deepEqual(localTitles('tt13918446','movie'),[]);
  const target={aliases:['Harry Potter',...localTitles('tt13918446','series')],year:2026,type:'series',season:1,episode:1};
  for(const suffix of ['2026 S01E01','1x01','Stagione 1 Episodio 1'])
    assert.ok(verifyRelease({title:name+' '+suffix+' ITA'},target),suffix);
  for(const suffix of ['2001 2160p','2001 S01E01','2026 S01E02','2026 S01E01 Trailer','S01E01-02'])
    assert.equal(verifyRelease({title:name+' '+suffix+' ITA'},target),null,suffix);
});

test('a shared localized title never bypasses the film year',()=>{
  for(const [id,year,other] of [['tt0108071',1993,2020],['tt2702920',2020,1993]]){
    const target={type:'movie',aliases:localTitles(id,'movie'),year};
    assert.ok(verifyRelease({title:'Il.giardino.segreto.'+year+'.ITA'},target));
    assert.equal(verifyRelease({title:'Il.giardino.segreto.'+other+'.ITA'},target),null);
  }
});

test('the language of a catalog title does not imply the language of the audio',()=>{
  const target={aliases:localTitles('tt2194499','movie'),year:2013,type:'movie'};
  const rows=aggregate([{title:'Questione.di.tempo.2013.ENG.SUB.ITA',hash:'a'.repeat(40)}],target);
  assert.equal(rows[0].tags,'ENG?');
});
