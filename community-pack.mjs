import {fileSeconds} from './runtime.mjs';
import { Buffer } from 'node:buffer';
import { inflateRawSync } from 'node:zlib';

// Wire data, not executable upstream code. This preset must match byte for byte
// for format 2 of the AIOStreams Community media-info protocol.
// Specification: https://community.aiostreams.org/api (Media info > Packs)
// Dictionary data: Viren070/AIOStreams v2.39.4 (AGPL-3.0)
// https://github.com/Viren070/AIOStreams/blob/v2.39.4/packages/core/src/db/repositories/media-info-codec.ts
// https://github.com/Viren070/AIOStreams/blob/v2.39.4/packages/core/src/media-info/pack.ts
// https://github.com/Viren070/AIOStreams/blob/v2.39.4/LICENSE
const dictionary = Buffer.from([
  '{"container":"mov,mp4,m4a,3gp,3g2,mj2","duration":2722.47,"size":1840123456,"bitrate":5407321,"chapters":false}',
  '{"container":"matroska,webm","chapters":true,"tracks":[]}',
  '{"index":0,"codec":"h264","profile":"High","bitrate":5000000,"default":true,"type":"video","width":1920,"height":1080,"fps":23.976023976023978,"avgFps":23.976023976023978,"bitDepth":8,"pixelFormat":"yuv420p","colorPrimaries":"bt709","colorRange":"tv","colorSpace":"bt709","colorTransfer":"bt709","aspectRatio":"16:9","codecTag":"avc1","level":41,"refFrames":4,"interlaced":false}',
  '{"index":0,"codec":"hevc","profile":"Main 10","default":true,"type":"video","width":3840,"height":2160,"fps":24,"avgFps":24,"bitDepth":10,"pixelFormat":"yuv420p10le","colorPrimaries":"bt2020","colorRange":"tv","colorSpace":"bt2020nc","colorTransfer":"smpte2084","aspectRatio":"16:9","level":153,"refFrames":1,"interlaced":false,"dvProfile":8,"dvLevel":6,"hdr10Plus":true}',
  '{"index":1,"codec":"truehd","profile":"Dolby TrueHD + Dolby Atmos","language":"eng","default":true,"type":"audio","channels":8,"channelLayout":"7.1","sampleRate":48000}',
  '{"index":2,"codec":"dts","profile":"DTS-HD MA","language":"eng","title":"Commentary","commentary":true,"type":"audio","channels":6,"channelLayout":"5.1(side)","sampleRate":48000}',
  '{"index":3,"codec":"eac3","profile":"Dolby Digital Plus + Dolby Atmos","language":"spa","title":"Latin American","bitrate":640000,"type":"audio","channels":6,"channelLayout":"5.1(side)","sampleRate":48000}',
  '{"index":4,"codec":"ac3","language":"fre","bitrate":384000,"type":"audio","channels":2,"channelLayout":"stereo","sampleRate":48000}',
  '{"index":5,"codec":"aac","profile":"LC","language":"jpn","type":"audio","channels":2,"channelLayout":"stereo","sampleRate":48000}',
  '{"index":6,"codec":"hdmv_pgs_subtitle","language":"eng","title":"SDH","bitrate":41234,"hearingImpaired":true,"type":"subtitle"}',
  '{"index":7,"codec":"subrip","language":"eng","title":"Forced","forced":true,"type":"subtitle"}',
  '{"index":8,"codec":"subrip","language":"por","title":"Brazilian","type":"subtitle"}',
  '{"index":9,"codec":"hdmv_pgs_subtitle","language":"eng","type":"subtitle"}',
  '{"index":10,"codec":"subrip","language":"spa","type":"subtitle"}',
  '{"index":11,"codec":"hdmv_pgs_subtitle","language":"fre","type":"subtitle"}',
  '{"index":12,"codec":"subrip","language":"ger","type":"subtitle"}',
  '{"index":13,"codec":"hdmv_pgs_subtitle","language":"ita","type":"subtitle"}',
  '{"index":14,"codec":"subrip","language":"por","type":"subtitle"}',
  '{"index":15,"codec":"hdmv_pgs_subtitle","language":"dut","type":"subtitle"}',
  '{"index":16,"codec":"subrip","language":"pol","type":"subtitle"}',
  '{"index":17,"codec":"hdmv_pgs_subtitle","language":"cze","type":"subtitle"}',
  '{"index":18,"codec":"subrip","language":"hun","type":"subtitle"}',
  '{"index":19,"codec":"hdmv_pgs_subtitle","language":"rum","type":"subtitle"}',
  '{"index":20,"codec":"subrip","language":"gre","type":"subtitle"}',
  '{"index":21,"codec":"hdmv_pgs_subtitle","language":"tur","type":"subtitle"}',
  '{"index":22,"codec":"subrip","language":"swe","type":"subtitle"}',
  '{"index":23,"codec":"hdmv_pgs_subtitle","language":"dan","type":"subtitle"}',
  '{"index":24,"codec":"subrip","language":"nor","type":"subtitle"}',
  '{"index":25,"codec":"hdmv_pgs_subtitle","language":"fin","type":"subtitle"}',
  '{"index":26,"codec":"subrip","language":"rus","type":"subtitle"}',
  '{"index":27,"codec":"hdmv_pgs_subtitle","language":"ukr","type":"subtitle"}',
  '{"index":28,"codec":"subrip","language":"heb","type":"subtitle"}',
  '{"index":29,"codec":"hdmv_pgs_subtitle","language":"ara","type":"subtitle"}',
  '{"index":30,"codec":"subrip","language":"hin","type":"subtitle"}',
  '{"index":31,"codec":"hdmv_pgs_subtitle","language":"tha","type":"subtitle"}',
  '{"index":32,"codec":"subrip","language":"vie","type":"subtitle"}',
  '{"index":33,"codec":"hdmv_pgs_subtitle","language":"ind","type":"subtitle"}',
  '{"index":34,"codec":"subrip","language":"may","type":"subtitle"}',
  '{"index":35,"codec":"hdmv_pgs_subtitle","language":"kor","type":"subtitle"}',
  '{"index":36,"codec":"subrip","language":"jpn","type":"subtitle"}',
  '{"index":37,"codec":"hdmv_pgs_subtitle","language":"chi","type":"subtitle"}',
].join(',') + '{"minors":[1],"names":["","records":[{"bitrate":,"chapters":false,"container":"matroska","duration":,"tracks":[{"codec":"","releaseFiles":1,"sizes":[],"sources":["probe","stremthru"],"title":"","versions":[1]');

const MiB = 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const count = n => Number.isSafeInteger(n) && n >= 0;
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const text = (s,max) => typeof s === 'string' && s.length <= max && !/[\x00-\x1F\x7F]/.test(s);
const positive = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const columns = ['versions','minors','sizes','sources','records'];
const flags = ['forced','commentary','hearingImpaired','visualImpaired','original','default','dub'];

function parseTracks(list) {
  if (!Array.isArray(list) || list.length > 256) return null;
  const out = [], ids = new Set();
  for (let i=0; i<list.length; i++) {
    const t = list[i];
    if (!record(t) || !['video','audio','subtitle'].includes(t.type)) return null;
    const idx = t.index === undefined ? i : t.index;
    if (!count(idx) || ids.has(idx)) return null;
    ids.add(idx);
    if (flags.some(k=>k in t && typeof t[k] !== 'boolean')) return null;
    if (['title','language','profile','codec'].some(k=>k in t && !text(t[k],512))) return null;
    if (t.type === 'video' || t.external || t.is_external || t.isExternal || t.disabled || t.enabled === false) continue;
    // Do not infer language from a track title or file name.
    const tag = t.language?.trim().toLowerCase().replace(/_/g,'-') || 'und';
    const language = /^[a-z]{2,3}(?:-[a-z0-9]{1,8})*$/.test(tag) ? tag : 'und';
    out.push({type:t.type, language, name:t.title || '',
      forced:t.forced === true, commentary:t.commentary === true,
      ...(t.type==='audio' && t.visualImpaired === true && {visualImpaired:true})});
  }
  return out;
}

// Null deliberately means "no usable metadata", never "no Italian track".
// Raw names stay internal and may only be used to match the requested file.
export function decodeCommunityPack(base64) {
  try {
    if (typeof base64 !== 'string' || base64.length < 4 || base64.length > 8*MiB ||
        base64.length%4 !== 0 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64)) return null;
    const buf = Buffer.from(base64,'base64');
    if (buf[0] !== 2) return null;
    const bytes = inflateRawSync(buf.subarray(1), {dictionary, maxOutputLength:4*MiB+1});
    if (bytes.length > 4*MiB) return null;
    const data = JSON.parse(decoder.decode(bytes));
    if (!record(data) || !Array.isArray(data.names) || !count(data.releaseFiles)) return null;
    const n = data.names.length;
    if (!n || n > 5000 || new Set(data.names).size !== n ||
        columns.some(k=>!Array.isArray(data[k]) || data[k].length !== n)) return null;
    const files = [];
    for (let i=0; i<n; i++) {
      const row = data.records[i], name = data.names[i], size = data.sizes[i];
      if (!text(name,1024) || !name.trim() || !(size === null || count(size)) ||
          !['probe','stremthru'].includes(data.sources[i]) || data.versions[i] !== 1 ||
          !count(data.minors[i]) || !record(row) || typeof row.chapters !== 'boolean' ||
          ('size' in row && !count(row.size)) ||
          ('duration' in row && !positive(row.duration))) return null;
      const ref = row.tracks;
      // The protocol lets a pack reuse a prior file's table (never a later one).
      const tracks = count(ref) && ref < i ? files[ref].tracks : parseTracks(ref);
      if (!tracks) return null;
      files.push({name, size:size ?? row.size ?? null, tracks,
        ...(fileSeconds(row.duration)?{durationSeconds:row.duration}:{})});
    }
    return files;
  } catch {
    return null;
  }
}

