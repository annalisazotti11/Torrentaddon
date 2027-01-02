/**
 * Inspect a file prefix, never media payloads. null means the table is not
 * safely readable. [] means it contains no enabled audio or subtitle tracks.
 * The caller must not interpret a missing language as English. If available,
 * the array carries a non-enumerable durationSeconds for the whole Segment.
 */
export function parseMatroskaTracks(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  const limit = Math.min(bytes.length, 1024 * 1024);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let budget = 4096;
  function check(valid) {
    if (!valid) throw new Error('Invalid or incomplete Matroska prefix');
  }

  // EBML IDs retain their marker bit. Sizes do not. Use multiplication
  // instead of bitwise shifts for large, often eight-byte Segment sizes.
  function element(at, end, root = false) {
    check(--budget >= 0);
    function vint(isId) {
      const first = bytes[at++];
      const width = Math.clz32(first) - 23;
      check(width <= (isId ? 4 : 8) && at + width - 1 <= end);
      const marker = 1 << (8 - width);
      let value = first - marker;
      let unknown = value === marker - 1;
      for (let i = 1; i < width; i++) {
        const octet = bytes[at++];
        value = value * 256 + octet;
        if (octet !== 255) unknown = false;
      }
      if (isId) {
        check(!unknown && (width === 1 || value >= 2 ** (7 * (width - 1)) - 1));
        return value + 2 ** (7 * width);
      }
      if (unknown) return Infinity;
      check(Number.isSafeInteger(at + value));
      return value;
    }
    const id = vint(true);
    const size = vint(false);
    const stop = at + size;
    // Only the enclosing Segment can be incomplete in a successful probe.
    check(stop <= end || (root && id === 0x18538067));
    return { id, start: at, end: Math.min(stop, end) };
  }
  function children(parent, visit) {
    for (let off = parent.start; off < parent.end;) {
      const item = element(off, parent.end);
      visit(item);
      off = item.end;
    }
  }
  function string(item, max = 96) {
    check(item.end - item.start <= max);
    const value = decoder.decode(bytes.subarray(item.start, item.end)).replace(/\0+$/, '');
    check(!/[\u0000-\u001f\u007f]/.test(value));
    return value;
  }
  function integer(item) {
    check(item.end - item.start <= 8);
    let value = 0;
    for (let i = item.start; i < item.end; i++) value = value * 256 + bytes[i];
    check(Number.isSafeInteger(value));
    return value;
  }
  function flag(item) {
    const n = integer(item);
    check(n <= 1);
    return n === 1;
  }
  function track(entry) {
    const seen = new Set();
    let type, codec, iso, ietf, name = '', enabled = true, forced = false, isDefault = true;
    let commentary = false, visualImpaired = false;
    children(entry, field => {
      switch (field.id) {
        case 0x83: type = integer(field); break;
        case 0x86: codec = string(field); break;
        case 0xb9: enabled = flag(field); break;
        case 0x88: isDefault = flag(field); break;
        case 0x55aa: forced = flag(field); break;
        // RFC 9559 §5.1.4.1.8 and §5.1.4.1.11. 0x55AB is hearing support.
        case 0x55ac: visualImpaired = flag(field); break;
        case 0x55af: commentary = flag(field); break;
        case 0x536e: name = string(field, 1024); break;
        case 0x22b59c: iso = string(field); break;
        case 0x22b59d: ietf = string(field); break;
        default: return; // CodecPrivate and nested media settings are opaque.
      }
      check(!seen.has(field.id));
      seen.add(field.id);
    });
    check(type > 0 && type <= 254 && codec && /^[\x21-\x7e]+$/.test(codec));
    if (!enabled || (type !== 2 && type !== 17)) return null;
    // Some muxers serialize locale tags (it_IT) or pad a fixed-size field
    // with spaces. Accept these in the actual language field only. Keep the
    // BCP 47 field authoritative, including an explicit "und".
    const language = (ietf ?? iso ?? 'und').trim()
      .replace(/^([a-z]{2,3})_([a-z]{2}|\d{3})$/i, '$1-$2');
    check(/^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$/.test(language));
    // Contradictory CodecID and TrackType cannot confirm a dub.
    check(!(type === 2 && /^[SV]_/.test(codec)));
    return { type: type === 2 ? 'audio' : 'subtitle', language, name, codec,
      forced, default: isDefault, ...(commentary && {commentary}),
      ...(type === 2 && visualImpaired && {visualImpaired}) };
  }
  function duration(info) {
    let scale, ticks;
    children(info, field => {
      if (field.id === 0x2ad7b1) { // TimestampScale in nanoseconds per tick
        check(scale === undefined);
        scale = integer(field);
        check(scale > 0);
      } else if (field.id === 0x4489) { // Duration in Segment ticks
        const n = field.end - field.start;
        check(ticks === undefined && (n === 4 || n === 8));
        const view = new DataView(bytes.buffer, bytes.byteOffset + field.start, n);
        ticks = n === 4 ? view.getFloat32(0) : view.getFloat64(0);
      }
    });
    const seconds = ticks * (scale ?? 1000000) / 1e9;
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  let rows = null;
  try {
    const header = element(0, limit);
    check(header.id === 0x1a45dfa3);
    let docType;
    children(header, field => {
      if (field.id !== 0x4282) return;
      check(docType === undefined);
      docType = string(field, 16);
    });
    check(docType === 'matroska' || docType === 'webm');
    let segment = element(header.end, limit, true);
    while (segment.id === 0xec) segment = element(segment.end, limit, true);
    check(segment.id === 0x18538067);
    let info;
    for (let pos = segment.start; pos < segment.end;) {
      const item = element(pos, segment.end);
      if (item.id === 0x1f43b675) break; // Never search beyond the first Cluster.
      if (item.id === 0x1549a966) info = info === undefined ? item : null;
      if (item.id === 0x1654ae6b && !rows) {
        const tracks = [];
        let count = 0;
        children(item, child => {
          if (child.id !== 0xae) return;
          check(++count <= 128);
          const row = track(child);
          if (row) tracks.push(row);
        });
        if (!count) return null;
        rows = tracks;
      }
      // Prefer a complete track table even when optional Info is malformed
      // or appears later than the available prefix. Never request more data.
      if (rows && info !== undefined) {
        const seconds = info && duration(info);
        if (seconds) Object.defineProperty(rows, 'durationSeconds', {value:seconds});
        break;
      }
      pos = item.end;
    }
  } catch {
    // rows is assigned only when the whole Tracks element has been validated.
  }
  return rows;
}
