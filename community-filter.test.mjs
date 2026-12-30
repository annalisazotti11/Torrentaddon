import test from 'node:test';
import assert from 'node:assert/strict';

const load = name => import('./community-filter.mjs?test=' + name);
const url = 'https://community.aiostreams.org/v1/media-info/filter';
const key = prefix => 'btih:' + prefix.padEnd(40, 'a');
const first = key('0123456789abcdef');
const reversed = key('efcdab8967452301');
const added = key('0102030405060708');
const last = key('1111111111111111');
const delta = (through = 17, keys = [], complete = true) => Response.json({ through, keys, complete });
const base = () => {
  const b = Buffer.alloc(36 + 40);
  b.write('AIMF');
  b[4] = 1;
  b.writeBigInt64LE(16n, 8);
  b.writeBigUInt64LE(0xf1234567ffffffffn, 16);
  b.writeUInt32LE(8, 24);
  b.writeUInt32LE(7, 28);
  b.writeUInt32LE(24, 32);
  // Fixed independent vector for 01 23 45 67 89 ab cd ef. Offsets 19/27/39,
  // signature 83, with both a low-word carry and a full 64-bit overflow.
  b[36 + 19] = 61;
  b[36 + 27] = 50;
  b[36 + 39] = 83 ^ 61 ^ 50;
  return b;
};

test('AIMF lookup is local, strict, ordered, deduplicated and includes paged additions', async t => {
  const { heldKeys } = await load('base');
  const log = [];
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    log.push([path, opts.redirect, opts.body]);
    if (path === url) return new Response(base());
    if (path === url + '/delta?after=16') return delta(22, [added, 'nh1:whatever'], false);
    return delta(30, [last]);
  });
  assert.deepEqual(await heldKeys([first.toUpperCase(), first+'0', 5, null]), []);
  assert.equal(log.length, 0);
  assert.deepEqual(await heldKeys([last, reversed, first, first, added]), [last, first, added]);
  assert.deepEqual(await heldKeys([first, reversed]), [first]);
  assert.deepEqual(log, [url, url + '/delta?after=16', url + '/delta?after=22']
    .map(path => [path, 'manual', undefined]));
});

test('ETag revalidation advances the delta cursor and resets it with a new snapshot', async t => {
  const { heldKeys } = await load('etag');
  let now = 0;
  t.mock.method(Date, 'now', () => now);
  const headers = [];
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (path, opts) => {
    if (path === url) {
      headers.push(opts.headers['If-None-Match']);
      return headers.length === 2 ? new Response(null, {status:304}) :
        new Response(base(), { headers: { ETag: '"v1"' } });
    }
    paths.push(path);
    return [delta(17,[added]), delta(18,[last]), delta(19,[])][paths.length - 1];
  });
  const all = [first, added, last];
  assert.deepEqual(await heldKeys(all), [first, added]);
  now = 299999;
  assert.deepEqual(await heldKeys(all), [first, added]);
  now++;
  assert.deepEqual(await heldKeys(all), all);
  now += 300000;
  assert.deepEqual(await heldKeys(all), [first]);
  assert.deepEqual(headers, [undefined, '"v1"', '"v1"']);
  assert.deepEqual(paths, [16,17,16].map(x => url+'/delta?after='+x));
});

test('incomplete or invalid filters and failed deltas reject without caching partial results', async t => {
  const { heldKeys } = await load('invalid');
  let response;
  let getDelta = () => delta();
  t.mock.method(globalThis, 'fetch', async path => path === url ? response : getDelta());
  const invalid = () => assert.rejects(heldKeys([first]), /Community filter unavailable/);
  const brokenSpan = base();
  brokenSpan.writeUInt32LE(6,24);
  const invalidMask = base();
  invalidMask.writeUInt32LE(2,28);
  for (response of [Response.redirect('https://invalid.example/'), new Response(null,{status:304}),
    new Response(null,{status:503}),new Response(Buffer.alloc(100)),new Response(base().subarray(0,70)),
    new Response(brokenSpan),new Response(invalidMask),new Response(base(),{headers:{'Content-Length':1e8}})]) {
    await invalid();
  }
  for (getDelta of [() => delta(16, [], false), () => delta(14), () => delta(17,[null]),
    () => new Response('invalid'), () => new Response(null, {status:429})]) {
    response = new Response(base());
    await invalid();
  }
  let p = 16;
  response = new Response(base());
  getDelta = () => delta(++p,[last],false);
  await invalid();
  assert.equal(p,18);
  response = new Response(base());
  getDelta = () => delta(21);
  assert.deepEqual(await heldKeys([first,last]),[first]);
});

test('aborted invocations do not share in-flight I/O with another worker request', async t => {
  const { heldKeys } = await load('abort');
  const ctrl = new AbortController();
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (path,opts) => {
    if (path !== url) return delta();
    if (++requests > 1) return new Response(base());
    return new Promise((resolve,reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')), {once:true});
    });
  });
  const blocked = heldKeys([first],ctrl.signal);
  const second = heldKeys([first]);
  ctrl.abort();
  await assert.rejects(blocked,{name:'AbortError'});
  assert.deepEqual(await second,[first]);
  assert.equal(requests,2);
  await assert.rejects(heldKeys([first],ctrl.signal),{name:'AbortError'});
});
