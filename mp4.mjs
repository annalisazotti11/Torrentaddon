// ISO BMFF metadata only. Never look for signatures inside a media payload.
const decoder = new TextDecoder();
const fourCC = (v, p) => String.fromCharCode(v.getUint8(p), v.getUint8(p+1), v.getUint8(p+2), v.getUint8(p+3));

// The header must be in the buffer. Its contents can extend beyond a head
// range, but never beyond the enclosing box or the known length of the file.
function header(v, offset, limit) {
  if (offset+8 > Math.min(limit, v.byteLength)) return null;
  let size = v.getUint32(offset);
  const type = fourCC(v, offset+4);
  let start = offset+8;
  if (size === 1) {
    if (start+8 > Math.min(limit, v.byteLength)) return null;
    size = v.getUint32(start)*4294967296 + v.getUint32(start+4);
    start += 8;
  } else if (size === 0) size = limit-offset;
  if (size < start-offset || size > limit-offset) return null;
  return {type, start, end:offset+size};
}

// A null size marks only a candidate boundary after an mdat. The caller must
// cap its Range and parse the returned bytes again, which may start with free.
export function locateMoov(bytes, fileSize = bytes?.length) {
  if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(fileSize) || fileSize < bytes.length) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let p = 0, afterMedia = false;
  for (let i=0; i<512; i++) {
    if (p+8 > bytes.length) return afterMedia && fileSize-p >= 8 ? {offset:p, size:null} : null;
    const box = header(v, p, fileSize);
    if (!box) return null;
    if (box.type === 'moov') return {offset:p, size:box.end-p};
    afterMedia = box.type === 'mdat' || (afterMedia && ['free','wide','skip'].includes(box.type));
    p = box.end;
  }
  return null;
}

function packedLang(code) {
  if (code & 0x8000) return 'und';
  const lang = String.fromCharCode(96+(code>>10), 96+((code>>5)&31), 96+(code&31));
  return /^[a-z]{3}$/.test(lang) ? lang : 'und';
}

// Accept either a head range containing the entire moov, or a range starting
// at the candidate boundary. Partial track tables must not imply a missing dub.
// The array may carry a non-enumerable durationSeconds for the whole movie.
export function parseMp4Tracks(bytes) {
  const hit = locateMoov(bytes);
  if (!hit) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  try {
    return extractTracks(v, header(v, hit.offset, bytes.length), (p,q)=>bytes.subarray(p,q));
  } catch { return null; }
}

// The same box validation and track decoding is used with either a continuous
// DataView or a bounded set of windows fetched at exact box boundaries.
function extractTracks(v, moov, read, sparse=false) {
  let budget = 8192;
  const invalid = () => { throw new RangeError('Bad MP4 metadata'); };
  function children(parent, skip=0, stopAt) {
    const list = [];
    if (skip>parent.end-parent.start) invalid();
    for (let p=parent.start+skip; p<parent.end;) {
      if (--budget < 0) invalid();
      const box = header(v, p, parent.end);
      if (!box) invalid();
      list.push(box);
      if (stopAt && box.type===stopAt) break;
      p = box.end;
    }
    return list;
  }
  function one(boxes, type) {
    const matches = boxes.filter(box=>box.type===type);
    if (matches.length > 1) invalid();
    return matches[0];
  }
  function text(box, skip=0) {
    if (!box || box.start+skip >= box.end) return '';
    const p = box.start+skip;
    return decoder.decode(read(p, Math.min(box.end,p+256))).split('\0',1)[0]
      .replace(/[\x00-\x1f\x7f]/g,' ').trim();
  }
  // A track-level KindBox is a FullBox containing two NUL-terminated
  // strings. Never interpret a value from a different role scheme.
  function dashRoles(boxes) {
    const roles = new Set();
    for (const box of boxes) {
      if (box.type!=='kind' || box.end-box.start<6 || box.end-box.start>128 ||
          v.getUint32(box.start)!==0) continue;
      const fields=decoder.decode(read(box.start+4,box.end)).split('\0');
      if (fields.length===3 && fields[0]==='urn:mpeg:dash:role:2011' && fields[2]==='')
        roles.add(fields[1]);
    }
    return roles;
  }
  function lang(media,quickTime) {
    const mdhd = one(media,'mdhd'), elng = one(media,'elng');
    let code = 'und';
    if (mdhd) {
      if (mdhd.end-mdhd.start<24) invalid();
      const version = v.getUint8(mdhd.start);
      const pos = mdhd.start+(version===1 ? 32 : 20);
      if (version>1 || pos+4>mdhd.end) invalid();
      const raw = v.getUint16(pos);
      // QuickTime's original media handler uses Macintosh language IDs.
      // 3 means Italian there, but is invalid as an ISO packed triplet.
      // Never map zero to English: many files use it for an absent tag.
      code = quickTime && raw===3 ? 'ita' : packedLang(raw);
    }
    // elng is a FullBox in ISO BMFF. QuickTime also permits a plain string.
    const tag = text(elng, elng && elng.start<elng.end && v.getUint8(elng.start)===0 ? 4 : 0)
      .replace(/^([a-z]{2,3})_([a-z]{2}|\d{3})$/i, '$1-$2');
    return /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i.test(tag) && !/^und(?:-|$)/i.test(tag) ? tag.toLowerCase() : code;
  }
  function samples(media) {
    let box;
    for (const id of ['minf','stbl','stsd']) {
      // A sparse read only needs the sample descriptions. Do not fetch
      // offsets or timing tables that follow stsd inside a large stbl.
      const stopAt = sparse && id==='stsd' ? id : undefined;
      box = one(box ? children(box,0,stopAt) : media,id);
      if (!box) return [];
    }
    if (box.end-box.start<8 || v.getUint8(box.start)!==0) invalid();
    const entries = children(box,8);
    if (entries.length!==v.getUint32(box.start+4)) invalid();
    return entries;
  }
  const contents = children(moov);
  const tracks = contents.filter(t=>t.type==='trak');
  if (!tracks.length || tracks.length>256) return null;
  const chapters = new Set(), found = [];
  for (const t of tracks) {
    const parts = children(t);
    const tkhd = one(parts,'tkhd'), tref = one(parts,'tref');
    let id, enabled = false;
    if (tkhd) {
      if (tkhd.end-tkhd.start<16) invalid();
      const ver = v.getUint8(tkhd.start);
      const pos = tkhd.start+(ver===1 ? 20 : 12);
      if (ver>1 || pos+4>tkhd.end) invalid();
      id = v.getUint32(pos);
      enabled = !!(v.getUint8(tkhd.start+3)&1);
    }
    if (tref) {
      for (const ref of children(tref)) if (ref.type==='chap') {
        if ((ref.end-ref.start)%4 || ref.end-ref.start>1024) invalid();
        for (let p=ref.start; p<ref.end; p+=4) chapters.add(v.getUint32(p));
      }
    }
    const mdia = one(parts,'mdia');
    if (!mdia) invalid();
    const media = children(mdia), h = one(media,'hdlr');
    if (!h || h.end-h.start<12) invalid();
    const handler = fourCC(v,h.start+8);
    if (!['soun','subt','sbtl','clcp','text'].includes(handler)) continue;
    const type = handler==='soun' ? 'audio' : 'subtitle';
    const entries = samples(media);
    const codec = entries[0]?.type || '';
    if (type==='audio' && entries.some(e=>['tx3g','wvtt','stpp','c608','c708','text'].includes(e.type))) invalid();
    // Generic QuickTime text tracks are often chapter labels or metadata.
    if (handler==='text' && !['tx3g','wvtt','stpp'].includes(codec)) continue;
    const udta = one(parts,'udta');
    const metadata = udta ? children(udta) : [];
    const quickTime = fourCC(v,h.start+4)==='mhlr';
    const pascal = quickTime && h.end-h.start>=25 && v.getUint8(h.start+24)===h.end-h.start-25;
    const handlerName = text(h,pascal ? 25 : 24);
    const name = text(one(metadata,'name')) || handlerName;
    const roles = dashRoles(metadata);
    // tx3g display flag 0x80000000 marks *all* cues as forced. A track
    // with only some forced cues (0x40000000) can still be full subtitles.
    const forced = type==='subtitle' && (roles.has('forced-subtitle') || (entries.length>0 && entries.every(e=>
      e.type==='tx3g' && e.end-e.start>=12 && !!(v.getUint32(e.start+8)&0x80000000))));
    found.push({id, track:{type,language:lang(media,quickTime),name,codec,forced,default:enabled,
      ...(handlerName && handlerName!==name && {handlerName}),
      ...(roles.has('commentary') && {commentary:true}),
      ...(type==='audio' && roles.has('description') && {visualImpaired:true})}});
  }
  const rows = found.filter(x=>!chapters.has(x.id)).map(x=>x.track);
  // A fragmented movie can have an mvhd covering only the first fragment.
  // In sparse mode never spend a range request on optional metadata.
  if (!contents.some(box=>box.type==='mvex')) {
    try {
      const seconds = movieDuration(v,one(contents,'mvhd'));
      if (seconds) Object.defineProperty(rows,'durationSeconds',{value:seconds});
    } catch { /* Missing window or ambiguous header: keep validated tracks. */ }
  }
  return rows;
}

function movieDuration(v,box) {
  if (!box || box.end-box.start<20) return;
  const version=v.getUint8(box.start);
  if (version>1 || (version===1 && box.end-box.start<32)) return;
  const p=box.start+(version===1 ? 20 : 12);
  const scale=v.getUint32(p);
  const ticks=version===1 ? v.getUint32(p+4)*4294967296+v.getUint32(p+8) : v.getUint32(p+4);
  // All ones signals an unknown duration. It is also unsafe for 64-bit ticks.
  if (!scale || !ticks || !Number.isSafeInteger(ticks) || (version===0 && ticks===0xffffffff)) return;
  return ticks/scale;
}

// A miss restarts the bounded metadata walk with an additional window. No
// allocation depends on a box size, even for gigabyte-scale moov and mdat.
class MissingWindow {
  constructor(offset) { this.offset=offset; }
}

export async function parseMp4Sparse(head, fileSize, readRange, maxRequests=4) {
  const hit = locateMoov(head, fileSize);
  if (!hit || !Number.isSafeInteger(maxRequests) || maxRequests<0) return null;
  if (hit.size!==null && hit.offset+hit.size<=head.length) return parseMp4Tracks(head);
  const windows=[{offset:0, bytes:head}];
  let remaining=Math.min(maxRequests,4);
  function byte(p) {
    if (!Number.isSafeInteger(p) || p<0 || p>=fileSize) throw new RangeError();
    for (const w of windows) {
      const i=p-w.offset;
      if (i>=0 && i<w.bytes.length) return w.bytes[i];
    }
    throw new MissingWindow(p);
  }
  const v={
    byteLength:fileSize,
    getUint8:byte,
    getUint16:p=>byte(p)*256+byte(p+1),
    getUint32:p=>byte(p)*16777216+byte(p+1)*65536+byte(p+2)*256+byte(p+3)
  };
  const read=(p,q)=>Uint8Array.from({length:q-p},(_,i)=>byte(p+i));
  for (;;) {
    let end=0;
    try {
      // If the initial range ends within mdat, inspect only subsequent box
      // headers until moov is located. Do not search mdat for a byte pattern.
      let p=hit.offset;
      for (let n=0; n<512; n++) {
        const box=header(v,p,fileSize);
        if (!box) return null;
        if (box.type==='moov') {
          end=box.end;
          return extractTracks(v,box,read,true);
        }
        if (!['free','wide','skip','mdat'].includes(box.type)) return null;
        p=box.end;
      }
      return null;
    } catch (e) {
      if (!(e instanceof MissingWindow) || remaining--<=0) return null;
      const start=e.offset;
      // Before locating moov only request a box header. After that, keep
      // each request strictly within moov and do not reread cached bytes.
      let amount=Math.min(end ? 65536 : 16,(end||fileSize)-start);
      for (const w of windows) if (w.offset>start) amount=Math.min(amount,w.offset-start);
      if (amount<=0) return null;
      try {
        const bytes=await readRange(start,amount);
        if (!(bytes instanceof Uint8Array) || bytes.length!==amount) return null;
        windows.push({offset:start,bytes});
      } catch { return null; }
    }
  }
}
