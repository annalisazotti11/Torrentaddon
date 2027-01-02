import {gunzipSync, inflateRawSync} from 'node:zlib';

// Only a bounded byte array enters here. No paths are opened or extracted.
const maxBytes = 2 * 1024 * 1024, maxCues = 6000, maxText = 1200;
const utf8 = new TextDecoder('utf-8', {fatal:true});
function invalid() { throw new Error('Invalid or unsupported subtitles'); }

const crcTable = Uint32Array.from({length:256}, (_,n) => {
  for (let i=0;i<8;i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function checksum(bytes) {
  let n = 0xffffffff;
  for (const byte of bytes) n = (n >>> 8) ^ crcTable[(n ^ byte) & 255];
  return (n ^ 0xffffffff) >>> 0;
}

// Use the central directory so streamed ZIPs with data descriptors work too.
// Ignore unrelated files. Only ever inflate a single, unencrypted SRT.
function unzip(bytes,acceptName) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = i => view.getUint16(i,true), u32 = i => view.getUint32(i,true);
  let end = bytes.length - 22;
  const min = Math.max(0,end-65535);
  while (end>=min && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==bytes.length)) end--;
  if (end<min || u32(end+4)!==0) invalid();
  const count = u16(end+10), directory = u32(end+16);
  if (!count || count>128 || u16(end+8)!==count || directory+u32(end+12)!==end) invalid();

  let pos = directory, english, unnamed, candidates = 0;
  let selected, score=0, tied=false, rejected=false;
  for (let i=0;i<count;i++) {
    if (pos+46>end || u32(pos)!==0x02014b50) invalid();
    const p = pos, len = u16(p+28);
    pos += 46+len+u16(p+30)+u16(p+32);
    if (!len || len>1024 || pos>end || u16(p+34)!==0) invalid();
    const path = utf8.decode(bytes.subarray(p+46,p+46+len)).replace(/\\/g,'/');
    if (!/\.srt$/i.test(path) || /(?:^|\/)(?:__MACOSX\/|\._)/i.test(path)) continue;
    if (/^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f]/i.test(path)) invalid();
    candidates++;
    const stem = path.slice(0,-4);
    const marked=/(?:^|[\W_])(?:english|eng|en)(?:$|[\W_])/i.test(stem);
    const foreign=/(?:^|[\W_])(?:italian[oa]?|french|spanish|german|portuguese|dutch|russian|japanese|chinese)(?:$|[\W_])|(?:^|[\W_])[a-z]{2,3}(?:[._-](?:sdh|hi|forced))?$/i.test(stem);
    if(acceptName){
      // Check the full normalized path before inflating a member. Prefer a
      // confirmed episode (2) to a generic match (1), then explicit English.
      const match=acceptName(path);
      if(match!==true&&match!==1&&match!==2){rejected=true;continue;}
      // An English directory must not override a different file language.
      if((!marked&&foreign)||/(?:^|[\W_])(?:it|ita|italian[oa]?|es|esp|spa|spanish|de|deu|ger|german|fr|fra|fre|french|pt|por|portuguese|ru|rus|russian|ja|jpn|japanese|zh|zho|chi|chinese|nl|dut|nld|dutch)(?:[._-](?:sdh|hi|forced))?$/i.test(stem))continue;
      const rank=Number(match)*2+Number(marked);
      if(rank>score){score=rank;selected=p;tied=false;}
      else if(rank===score)tied=true;
    }else if(marked)english ??= p;
    // A provider queried in English can also return one unlabelled SRT.
    else if (!foreign) unnamed = p;
  }
  if(acceptName&&(tied||rejected&&score<4))invalid();
  const p = acceptName ? selected : english ?? (candidates===1 ? unnamed : undefined);
  if (pos!==end || p===undefined) invalid();
  const flags=u16(p+8), method=u16(p+10), local=u32(p+42);
  const size=u32(p+24), compressed=u32(p+20), len=u16(p+28);
  if ((flags & 0x2041) || ![0,8].includes(method) || !size || size>maxBytes ||
      local+30>directory || u32(local)!==0x04034b50 || u16(local+6)!==flags ||
      u16(local+8)!==method || u16(local+26)!==len) invalid();
  const offset = local+30+len+u16(local+28);
  if (!compressed || offset+compressed>directory) invalid();
  for (let i=0;i<len;i++) if (bytes[p+46+i]!==bytes[local+30+i]) invalid();
  const content = bytes.subarray(offset,offset+compressed);
  const plain = method===8 ? inflateRawSync(content,{maxOutputLength:size}) : content;
  if (plain.length!==size || checksum(plain)!==u32(p+16)) invalid();
  return plain;
}

const entities = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',hellip:'…',rsquo:'’',lsquo:'‘',ldquo:'“',rdquo:'”'};
function entity(match,key) {
  if (key[0]!=='#') return entities[key.toLowerCase()] ?? match;
  const n = Number(key.slice(1).replace(/^x/i,'0x'));
  return n<=0x10ffff && !(n>=0xd800 && n<=0xdfff) ? String.fromCodePoint(n) : '';
}
const credit = /^(?:(?:english |italian )?(?:subtitles?|captions?|sync(?:ed|hroni[sz]ed)?|timing|translated|translation|corrected|transcribed|encoded|downloaded)(?: (?:and|&) (?:sync(?:ed)?|corrected|corrections?|translated|transcribed|timing|subtitles?))? (?:by|from)\b|sottotitoli (?:di|a cura di)\b|(?:www\.)?(?:opensubtitles|subscene|addic7ed)\b)/i;
function clean(text) {
  if (typeof text!=='string' || text.length>maxText) invalid();
  return text.replace(/&(#(?:\d{1,7}|x[a-f0-9]{1,6})|[a-z]{2,8});/gi,entity)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,'')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
    .replace(/<br\s*\/?>/gi,'\n').replace(/<[^<>]*>|\{\\[^{}]*\}/g,'').replace(/[<>]/g,'')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi,'')
    .split('\n').map(line=>line.replace(/\s+/g,' ').trim())
    .filter(line=>line && !credit.test(line)).join('\n');
}

const timing = /^((?:\d{1,2}:)?[0-5]\d:[0-5]\d[,.]\d{3})[ \t]*-->[ \t]*((?:\d{1,2}:)?[0-5]\d:[0-5]\d[,.]\d{3})(?:[ \t].*)?$/;
function millis(t) {
  const [ms,s,m,h=0] = t.split(/[:,.]/).reverse().map(Number);
  return ((h*60+m)*60+s)*1000+ms;
}
function check(start,end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start<0 || end<=start || end>=360000000) invalid();
}

export function parseCaptions(bytes,acceptName) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>maxBytes) invalid();
  let plain = bytes;
  if (bytes[0]===0x1f && bytes[1]===0x8b) plain = gunzipSync(bytes,{maxOutputLength:maxBytes});
  else if (bytes[0]===0x50 && bytes[1]===0x4b) plain = unzip(bytes,acceptName);
  const lines = utf8.decode(plain).replace(/\r\n?/g,'\n').split('\n',50001);
  if (lines.length>50000) invalid();
  const cues=[];
  let i=0;
  const vtt = /^WEBVTT(?:[ \t]|$)/.test(lines[0]);
  if (vtt) i++;
  while (i<lines.length) {
    if (!lines[i].trim()) { i++; continue; }
    const first=i;
    while (i<lines.length && lines[i].trim()) i++;
    if (vtt && /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(lines[first].trim())) continue;
    let at=first;
    if (!lines[at].includes('-->')) at++;
    if (at>=i && /^\d+$/.test(lines[first].trim())) continue;
    const match = at<i && timing.exec(lines[at].trim());
    if (!match) {
      if (vtt && first===1 && !lines.slice(first,i).some(line=>line.includes('-->'))) continue;
      invalid();
    }
    const start=millis(match[1]), end=millis(match[2]);
    check(start,end);
    const body = lines.slice(at+1,i).join('\n');
    if (body.includes('-->')) invalid();
    const text=clean(body);
    if (!text) continue;
    // Overlaps are valid, but a second timeline starting over can interleave
    // two episodes. Do not sort it into a misleadingly valid subtitle file.
    if (cues.length>=maxCues||start<cues.at(-1)?.start) invalid();
    cues.push({start,end,text});
  }
  if (!cues.length) invalid();
  return cues;
}

const two = n=>String(n).padStart(2,'0');
function time(ms) {
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60]
    .map(two).join(':')+','+String(ms%1000).padStart(3,'0');
}
function wrap(line) {
  // For a cue that fits in two lines, avoid a one-word tail. Prefer a
  // clause boundary without leaving a short Italian article hanging.
  if(line.length>42&&line.length<=85){
    let best,penalty=Infinity;
    for(let i=line.length-43;i<=42;i++){
      if(line[i]!==' ')continue;
      const left=line.slice(0,i);
      const split=Math.abs(i-(line.length-i-1))+
        (/(?:^| )(?:il|lo|i|gli|la|le|un|una|di|da|del|delle|della|in|a|per|e|o|con|su)$/i.test(left)?10:0)-
        (/[.,:;!?…]$/.test(left)?8:0);
      if(split<penalty){best=i;penalty=split;}
    }
    if(best!==undefined)return line.slice(0,best)+'\r\n'+line.slice(best+1);
  }
  const words=line.split(' '), lines=[];
  let current='';
  for (const word of words) {
    if (current && current.length+1+word.length>42) { lines.push(current); current=''; }
    current += (current?' ':'')+word;
  }
  lines.push(current);
  return lines.join('\r\n');
}
function italian(line) {
  return wrap(line.replace(/\.{3,}/g,'…').replace(/ +([,.;:!?\u2026])/g,'$1')
    .replace(/(\p{L})'(?=\p{L})/gu,'$1’').replace(/\b(po)'(?=\W|$)/gi,'$1’')
    .replace(/\b(l|d|all|dall|dell|nell|sull|un|quest|quell|c|mezz)['’] +(?=\p{L})/giu,'$1’')
    .replace(/"([^"]+)"/g,'«$1»'));
}

export function renderSrt(cues) {
  if (!Array.isArray(cues) || cues.length>maxCues) invalid();
  const blocks=[];
  const encoder=new TextEncoder();
  let length=0;
  for (const cue of cues) {
    if (!cue) invalid();
    const {start,end}=cue;
    check(start,end);
    const text=clean(cue.text);
    if (!text) continue;
    const block=[blocks.length+1,time(start)+' --> '+time(end),...text.split('\n').map(italian)].join('\r\n');
    length+=encoder.encode(block).length+4;
    if (length>maxBytes) invalid();
    blocks.push(block);
  }
  if (!blocks.length) invalid();
  return blocks.join('\r\n\r\n')+'\r\n';
}
