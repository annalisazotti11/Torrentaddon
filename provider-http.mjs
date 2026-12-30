// Isolate-local only. Retain the origin, status and deadline, never a request.
const pauses = new Map();
const capacity = 128;

function pause(origin, status, header) {
  const now = Date.now();
  const value = header?.trim() || '';
  let until;
  if (/^\d+$/.test(value)) until = now + Number(value) * 1000;
  else if (/^[A-Za-z]{3,9}[, ]/.test(value)) until = Date.parse(value);
  if (!Number.isSafeInteger(until)) until = now + (status === 429 ? 30000 : 5000);
  // A later response from an already active request cannot shorten the pause.
  if (until <= now || pauses.get(origin)?.until >= until) return;
  pauses.delete(origin);
  if (pauses.size >= capacity) {
    for (const [key, entry] of pauses) if (entry.until <= now) pauses.delete(key);
    if (pauses.size >= capacity) pauses.delete(pauses.keys().next().value);
  }
  pauses.set(origin, {status, until});
}

export async function providerFetch(url, options) {
  const origin = new URL(url instanceof Request ? url.url : url).origin;
  const entry = pauses.get(origin);
  if (entry) {
    if (entry.until > Date.now()) throw new Error('HTTP ' + entry.status);
    pauses.delete(origin);
  }
  const response = await fetch(url, options);
  if (response.ok) return response;
  const {status} = response;
  if (status === 429 || status === 503) {
    pause(origin, status, response.headers?.get?.('Retry-After'));
  }
  try { await response.body?.cancel(); } catch { /* Preserve the HTTP error. */ }
  throw new Error('HTTP ' + status);
}
