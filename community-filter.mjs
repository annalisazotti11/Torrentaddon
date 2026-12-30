// AIOStreams Community's AIMF v1 membership test, specified at
// https://community.aiostreams.org/api. A positive is only a lookup candidate.
// Neither the snapshot nor delta endpoints receive the caller's candidate keys.
const endpoint = 'https://community.aiostreams.org/v1/media-info/filter';
const maxBaseBytes = 8 * 1024 * 1024;
const maxDeltaBytes = 4 * 1024 * 1024;
const isKey = value => typeof value === 'string' && /^btih:[0-9a-f]{40}$/.test(value);
const requireValid = condition => {
  if (!condition) throw new Error('Community filter unavailable');
};

// Module state holds only fully validated public data. A running fetch, stream
// or promise belongs to its own Cloudflare request and is never shared.
let snapshot;

function decode(bytes) {
  requireValid(bytes.length >= 36);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  requireValid(view.getUint32(0) === 0x41494d46 && view.getUint32(4, true) === 1);
  const through = Number(view.getBigInt64(8, true));
  const seed = view.getBigUint64(16, true);
  const span = view.getUint32(24, true);
  const mask = view.getUint32(28, true);
  const scale = view.getUint32(32, true);
  requireValid(Number.isSafeInteger(through) && through >= 0);
  requireValid(span > 0 && (span & (span - 1)) === 0 && mask === span - 1);
  requireValid(scale > 0 && scale % span === 0 && scale + span * 2 <= bytes.length - 36);
  return { through, seed, span, mask: BigInt(mask), scale: BigInt(scale),
    table: bytes.subarray(36), added: new Set() };
}

function candidate(filter, key) {
  if (filter.added.has(key)) return true;
  let head = 0n;
  // The key's first eight bytes form a little-endian word. The btih kind is 1.
  for (let i = 19; i >= 5; i -= 2) {
    head = (head << 8n) | BigInt(parseInt(key.slice(i, i + 2), 16));
  }
  let x = BigInt.asUintN(64, (head ^ 1n) + filter.seed);
  // Standard MurmurHash3 fmix64 as used by the on-wire filter.
  x = BigInt.asUintN(64, (x ^ (x >> 33n)) * 0xff51afd7ed558ccdn);
  x = BigInt.asUintN(64, (x ^ (x >> 33n)) * 0xc4ceb9fe1a85ec53n);
  x ^= x >> 33n;
  const first = Number((x * filter.scale) >> 64n);
  const second = (first + filter.span) ^ Number((x >> 18n) & filter.mask);
  const third = (first + filter.span * 2) ^ Number(x & filter.mask);
  const tag = Number((x ^ (x >> 32n)) & 255n);
  return (filter.table[first] ^ filter.table[second] ^ filter.table[third]) === tag;
}

async function limited(response, limit) {
  if (response.status !== 200 || !response.body ||
      Number(response.headers.get('Content-Length')) > limit) {
    await response.body?.cancel();
    requireValid(false);
  }
  const reader = response.body.getReader();
  const parts = [];
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > limit || parts.length >= 16384) {
        await reader.cancel();
        requireValid(false);
      }
      parts.push(part.value);
    }
  } finally { reader.releaseLock(); }
  if (parts.length === 1) return parts[0];
  const bytes = new Uint8Array(length);
  let p = 0;
  for (const part of parts) {
    bytes.set(part, p);
    p += part.length;
  }
  return bytes;
}

async function refresh(previous, signal) {
  const options = { signal, redirect: 'manual' };
  const headers = previous?.etag ? { 'If-None-Match': previous.etag } : {};
  const res = await fetch(endpoint, { ...options, headers });
  let next;
  if (res.status === 304) {
    requireValid(previous?.etag);
    next = { ...previous, added: new Set(previous.added) };
  } else {
    next = decode(await limited(res, maxBaseBytes));
    const etag = res.headers.get('etag');
    if (etag && etag.length <= 256) next.etag = etag;
  }
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let page = 0; page < 2; page++) {
    const response = await fetch(endpoint + '/delta?after=' + next.through, options);
    const delta = JSON.parse(decoder.decode(await limited(response, maxDeltaBytes)));
    requireValid(typeof delta?.complete === 'boolean' && Array.isArray(delta.keys) &&
      Number.isSafeInteger(delta.through) && delta.through >= next.through &&
      (delta.complete || delta.through > next.through));
    for (const key of delta.keys) {
      requireValid(typeof key === 'string');
      if (isKey(key)) next.added.add(key);
      requireValid(next.added.size <= 40000);
    }
    next.through = delta.through;
    if (delta.complete) return next;
  }
  requireValid(false);
}

export async function heldKeys(keys, signal) {
  const valid = [...new Set(keys.filter(isKey))];
  if (!valid.length) return [];
  signal?.throwIfAborted();
  let active = snapshot;
  if (!active || active.until <= Date.now()) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, 4000);
    try {
      active = await refresh(active, controller.signal);
      requireValid(!controller.signal.aborted);
      active.until = Date.now() + 300000;
      if (!snapshot || snapshot.through <= active.through) snapshot = active;
      else active = snapshot;
    } catch {
      signal?.throwIfAborted();
      throw new Error('Community filter unavailable');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  }
  return valid.filter(key => candidate(active, key));
}
