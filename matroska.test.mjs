import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMatroskaTracks as parse } from './matroska.mjs';

const join = (...buffers) => Buffer.concat(buffers);
const hex = value => Buffer.from(value, 'hex');
function el(id, ...parts) {
  const body = join(...parts);
  const n = body.length;
  assert.ok(n < 16383);
  return join(hex(id), n < 127 ? Buffer.of(128 + n) : Buffer.of(64 + (n >> 8), n & 255), body);
}
const str = (id, value) => el(id, Buffer.from(value));
const tag = value => str('22b59c', value);
const header = (kind = 'matroska') => el('1a45dfa3', str('4282', kind));
const segment = (...parts) => join(header(), hex('1853806701ffffffffffffff'), ...parts);
const file = (...entries) => segment(el('1654ae6b', ...entries));
const entry = (type, codec, ...fields) => el('ae',
  el('83', Buffer.of(type)), str('86', codec), ...fields);
const audio = (...fields) => entry(2, 'A_EAC3', ...fields);
const sub = (...fields) => entry(17, 'S_TEXT/ASS', ...fields);
const video = entry(1, 'V_MPEGH/ISO/HEVC', tag('ita'));

test('Matroska reads audio and subtitle languages independently, ignoring video and codec data', () => {
  const fake = el('63a2', sub(tag('ita')), Buffer.alloc(260));
  const data = file(video, audio(tag('ger'), fake), sub(tag('eng'), str('536e', 'English')));
  assert.deepEqual(parse(data), [
    { type:'audio', language:'ger', name:'', codec:'A_EAC3', forced:false, default:true },
    { type:'subtitle', language:'eng', name:'English', codec:'S_TEXT/ASS', forced:false, default:true },
  ]);
});

test('WebM prioritizes BCP 47 regardless of field order and handles disabled and forced tracks', () => {
  const tracks = el('1654ae6b',
    audio(tag('ita'), el('b9', Buffer.of(0))),
    entry(2, 'A_OPUS', str('22b59d', 'en-US'), tag('ita')),
    sub(tag('eng'), str('22b59d', 'it-IT'), el('55aa', Buffer.of(1)),
      el('88', Buffer.of(0)), str('536e', 'Forzati – città\0')));
  const data = join(header('webm'), el('ec', hex('1234')), el('18538067', tracks));
  assert.deepEqual(parse(new Uint8Array(data)), [
    { type:'audio', language:'en-US', name:'', codec:'A_OPUS', forced:false, default:true },
    { type:'subtitle', language:'it-IT', name:'Forzati – città', codec:'S_TEXT/ASS', forced:true, default:false },
  ]);
});

test('Do not infer missing languages from a title, a track name, or EBML defaults', () => {
  const row = parse(file(audio(str('536e', 'Italiano'))))[0];
  assert.equal(row.language, 'und');
  assert.deepEqual(parse(file(video)), []);
  assert.deepEqual(parse(file(sub(el('b9', Buffer.of(0))))), []);
});

test('Matroska keeps commentary and visual accessibility flags separate from hearing support', () => {
  const flag=id=>el(id,Buffer.of(1));
  const rows=parse(file(
    audio(tag('ita'),flag('55ac')),audio(flag('55af'),tag('eng')),
    sub(tag('ita'),flag('55af')),sub(tag('eng'),flag('55ab')),
    audio(tag('ita'),el('55af',Buffer.of(0)),el('55ac',Buffer.of(0)),flag('55ab'))));
  assert.deepEqual(rows.map(t=>[t.type,!!t.commentary,!!t.visualImpaired]),[
    ['audio',false,true],['audio',true,false],['subtitle',true,false],
    ['subtitle',false,false],['audio',false,false]
  ]);
  for (const id of ['55ac','55af']) {
    assert.equal(parse(file(audio(flag(id),flag(id)))),null);
    assert.equal(parse(file(audio(el(id,Buffer.of(2))))),null);
  }
});

test('Accept a complete Tracks table in the prefix of a large file but reject every earlier cut', () => {
  const prefix = join(header(), hex('185380670100000300000000'),
    el('114d9b74', hex('0000')), el('ec', Buffer.alloc(150)),
    el('1549a966', el('7ba9', audio(tag('eng')))),
    el('1654ae6b', el('bf', Buffer.alloc(4)), audio(tag('ita')), sub(tag('ger'))));
  for (let n = 0; n < prefix.length; n++) assert.equal(parse(prefix.subarray(0, n)), null);
  assert.deepEqual(parse(prefix).map(row => row.language), ['ita', 'ger']);
  const data = join(prefix, hex('1f43b675ff'));
  assert.deepEqual(parse(data), parse(prefix));
});

test('Reject bogus EBML, spoofed Tracks blocks, missing codec, and broken sizes', () => {
  const table = el('1654ae6b', audio(tag('ita')));
  const malformed = [
    null, [], {}, new Uint8Array(), Buffer.from('ita\nA_EAC3'),
    join(header('wrong'), el('18538067', table)),
    join(el('1a45dfa3'), el('18538067', table)),
    join(header(), hex('1853806780'), table),
    join(header(), hex('1853806701fffffffffffffe'), table),
    segment(el('ec', table)), segment(el('1f43b675', table), table),
    segment(hex('1654ae6bff'), audio(tag('ita'))), segment(hex('1654ae6b00')),
    segment(hex('1654ae6b82ae84'), audio(tag('ita'))),
    segment(hex('00'), table), segment(hex('ff80'), table),
    file(), file(el('ae', tag('ita'))), file(el('ae', el('83', Buffer.of(2)))),
    file(audio(tag('ita'), tag('ger'))), file(audio(el('88', Buffer.of(2)))),
    file(audio(tag('eng\nITA'))), file(audio(el('536e', hex('ffa0')))),
    file(audio(tag('eng')), sub(hex('22b59c87'))),
  ];
  for (const [i, data] of malformed.entries()) assert.equal(parse(data), null, 'input ' + i);
});

test('Bound work on large or adversarial inputs', () => {
  const table = el('1654ae6b', audio(tag('eng')));
  assert.equal(parse(segment(...Array(4096).fill(hex('ec80')), table)), null);
  assert.equal(parse(file(...Array(129).fill(audio()))), null);
  assert.equal(parse(file(audio(str('536e', 'x'.repeat(1025))))), null);
  assert.equal(parse(segment(hex('ec300000'), Buffer.alloc(1024 * 1024), table)), null);
});

function duration(ticks, width=8) {
  const data = Buffer.alloc(width);
  if (width === 8) data.writeDoubleBE(ticks);
  else data.writeFloatBE(ticks);
  return el('4489', data);
}

test('Matroska and WebM expose Segment seconds with either float width and either Info order', () => {
  const tracks = el('1654ae6b', video, audio(tag('ita')));
  const normal = segment(el('1549a966', duration(6240500)), tracks);
  assert.equal(parse(normal).durationSeconds, 6240.5);
  assert.deepEqual(parse(normal), parse(segment(tracks)));
  const info = el('1549a966', duration(45000, 4), el('2ad7b1', hex('1e8480')));
  const webm = join(header('webm'), el('18538067', tracks, info));
  assert.equal(parse(webm).durationSeconds, 90);
  assert.deepEqual(parse(webm.subarray(0, -1)), parse(segment(tracks)));
});

test('Bad, missing or hidden Segment duration cannot spoil tracks or imply a short video', () => {
  const tracks = el('1654ae6b', audio(tag('eng')));
  const fields = [duration(0),duration(-1),duration(NaN),duration(Infinity),el('4489',hex('ff')),
    join(duration(1), duration(2)),join(duration(1), el('2ad7b1', hex('00'))),
    join(duration(5),el('2ad7b1',hex('01')),el('2ad7b1',hex('02'))),el('ec',duration(10))];
  for (const field of fields) {
    const rows = parse(segment(el('1549a966',field), tracks));
    assert.equal(rows[0].language, 'eng');
    assert.equal(rows.durationSeconds, undefined);
  }
  const fake = el('1549a966',duration(1000));
  assert.equal(parse(segment(tracks,el('1f43b675',fake),fake)).durationSeconds,undefined);
});
