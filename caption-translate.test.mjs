import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cueGroups,checkedOutput,translateGroup,isItalian} from './caption-translate.mjs';

test('batch uses only text, preserves cue count and excludes song lines',()=>{
  const data=Array.from({length:77},(_,i)=>({text:i===0?'♪ la la ♪\nGoodbye!':'Let us go.',start:i*1500,end:i*1500+1000}));
  const groups=cueGroups(data);
  assert.deepEqual(groups.map(g=>g.length),[36,36,5]);
  assert.equal(groups[0][0],'[music]\nGoodbye!');
});
test('structured response must account for each separate cue',()=>{
  const source=['Are you coming?','Of course!'];
  assert.deepEqual(checkedOutput({choices:[{message:{content:'{"c1":"Certo!","c0":"Vieni?"}'}}]},source),['Vieni?','Certo!']);
  for(const payload of [{c0:'Vieni?'},{c0:'ok',c1:' '},{c0:'ok',c1:'<i>Ciao</i>'},{c1:'A',c2:'B'},{c0:'ok',c1:'see https://bad.test'}])
    assert.equal(checkedOutput(payload,source),null);
});
test('a malformed batch can be split but missing cues are never published',async()=>{
  const requests=[];
  const ai={run:async(model,body)=>{
    requests.push(body);
    const lines=JSON.parse(body.messages[1].content);
    return {response:Object.keys(lines).length===2?{}:{c0:lines.c0==='Hello'?'Ciao':'Perfetto'}};
  }};
  assert.deepEqual(await translateGroup(ai,['Hello','Great']),['Ciao','Perfetto']);
  assert.equal(requests.length,3);
  assert.equal(requests[0].messages[1].content,'{"c0":"Hello","c1":"Great"}');
  await assert.rejects(translateGroup({run:async()=>({})},['Test']),/incomplete/);
});
test('the language guard rejects an English transcript and accepts spoken Italian',()=>{
  assert.equal(isItalian(['I have to go home. Do you think that we could leave now?']),false);
  assert.equal(isItalian(['Io devo tornare a casa. Che ne dici se ci andiamo ora? Non è tardi.']),true);
});

test('two speakers remain separate when translation loses line breaks or dashes',()=>{
  const source=['- Who is there?\n- It is me.'];
  const expected=['- Chi è?\n- Sono io.'];
  for(const text of ['- Chi è? - Sono io.', '– Chi è? — Sono io.', '- Chi è?\r\n- Sono io.',
    '-Chi è?\\n-Sono io.', 'Chi è?\nSono io.', 'Chi è? - Sono io.']){
    assert.deepEqual(checkedOutput({c0:text},source),expected,text);
  }
  assert.deepEqual(checkedOutput({c0:'Sono in ritardo — di nuovo.'},['I am late again.']),['Sono in ritardo — di nuovo.']);
  assert.deepEqual(checkedOutput({c0:'Temperatura - 10 gradi.'},['Temperature minus ten.']),['Temperatura - 10 gradi.']);
});

test('a missing speaker or timecode is not a publishable translation',async()=>{
  const source=['- Who is there?\n- It is me.','Wait here.'];
  assert.equal(checkedOutput({c0:'- Chi è?',c1:'Aspetta qui.'},source),null);
  assert.equal(checkedOutput({c0:'00:05:02,100'},['Hello!']),null);
  let count=0;
  const ai={run:async()=>{count++;return {response:{c0:'- Chi è?',c1:'Aspetta qui.'}}}};
  assert.deepEqual(await translateGroup(ai,source,0,true),[null,'Aspetta qui.']);
  assert.equal(count,1);
});
