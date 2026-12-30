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
export function parseMp4Tracks(bytes) {
  const hit = locateMoov(bytes);
  if (!hit) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let budget = 8192;
  const invalid = () => { throw new RangeError('Bad MP4 metadata'); };
  function children(parent, skip=0) {
    const list = [];
    for (let p=parent.start+skip; p<parent.end;) {
      if (--budget < 0) invalid();
      const box = header(v, p, parent.end);
      if (!box) invalid();
      list.push(box);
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
    return decoder.decode(bytes.subarray(p, Math.min(box.end,p+256))).split('\0',1)[0]
      .replace(/[\x00-\x1f\x7f]/g,' ').trim();
  }
  function lang(media) {
    const mdhd = one(media,'mdhd'), elng = one(media,'elng');
    let code = 'und';
    if (mdhd) {
      const version = v.getUint8(mdhd.start);
      const pos = mdhd.start+(version===1 ? 32 : 20);
      if (version>1 || pos+4>mdhd.end) invalid();
      code = packedLang(v.getUint16(pos));
    }
    // elng is a FullBox in ISO BMFF. QuickTime also permits a plain string.
    const tag = text(elng, elng && v.getUint8(elng.start)===0 ? 4 : 0);
    return /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i.test(tag) && !/^und(?:-|$)/i.test(tag) ? tag.toLowerCase() : code;
  }
  function samples(media) {
    let box;
    for (const id of ['minf','stbl','stsd']) {
      box = one(box ? children(box) : media,id);
      if (!box) return [];
    }
    if (box.end-box.start<8 || v.getUint8(box.start)!==0) invalid();
    const entries = children(box,8);
    if (entries.length!==v.getUint32(box.start+4)) invalid();
    return entries;
  }
  try {
    const moov = header(v, hit.offset, bytes.length);
    const tracks = children(moov).filter(t=>t.type==='trak');
    if (!tracks.length || tracks.length>256) return null;
    const chapters = new Set(), found = [];
    for (const t of tracks) {
      const parts = children(t);
      const tkhd = one(parts,'tkhd'), tref = one(parts,'tref');
      let id, enabled = false;
      if (tkhd) {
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
      // Generic QuickTime text tracks are often chapter labels or metadata.
      if (handler==='text' && !['tx3g','wvtt','stpp'].includes(codec)) continue;
      const udta = one(parts,'udta');
      const name = (udta && text(one(children(udta),'name'))) || text(h,24);
      // tx3g display flag 0x80000000 marks *all* cues as forced. A track
      // with only some forced cues (0x40000000) can still be full subtitles.
      const forced = type==='subtitle' && entries.length>0 && entries.every(e=>
        e.type==='tx3g' && e.end-e.start>=12 && !!(v.getUint32(e.start+8)&0x80000000));
      found.push({id, track:{type,language:lang(media),name,codec,forced,default:enabled}});
    }
    return found.filter(x=>!chapters.has(x.id)).map(x=>x.track);
  } catch { return null; }
}
