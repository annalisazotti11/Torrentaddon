import test from 'node:test';
import assert from 'node:assert/strict';
import {providerFetch} from './provider-http.mjs';

const start = Date.UTC(2026, 3, 5, 6);
function clock(t) {
  let now = start;
  t.mock.method(Date, 'now', () => now);
  return ms => { now += ms; };
}
const fail = (status, retry) => new Response(null, {
  status, headers: retry === undefined ? {} : {'Retry-After': retry}
});

test('active providers get the same arguments and their successful responses stay readable', async t => {
  const url = new URL('https://active.invalid/search?q=abc');
  const options = {headers: {Authorization:'Bearer synthetic'}, signal:new AbortController().signal};
  const response = new Response('results');
  const request = t.mock.method(globalThis, 'fetch', async () => response);
  assert.equal(await providerFetch(url, options), response);
  assert.equal(request.mock.callCount(), 1);
  const args = request.mock.calls[0].arguments;
  assert.equal(args[0], url);
  assert.equal(args[1], options);
  assert.equal(await response.text(), 'results');
});

test('HTTP errors cancel the body and never retry or expose URL details', async t => {
  let cancelled = 0;
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(
    new ReadableStream({cancel() { cancelled++; throw new Error('cancel failed'); }}),
    {status:403, headers:{'Retry-After':'60'}}
  ));
  for (let i=1; i<=2; i++) {
    await assert.rejects(providerFetch('https://forbidden.invalid/?token=synthetic'), {message:'HTTP 403'});
    assert.equal(request.mock.callCount(), i);
    assert.equal(cancelled, i);
  }
});

test('seconds apply across paths on the same origin only and expire exactly on time', async t => {
  const advance = clock(t);
  let first = true;
  const request = t.mock.method(globalThis, 'fetch', async () => {
    if (!first) return new Response();
    first = false;
    return fail(429,'12');
  });
  await assert.rejects(providerFetch('https://A.invalid:443/a?secret=test'), {message:'HTTP 429'});
  advance(11999);
  const url = new Request('https://a.invalid/b');
  await assert.rejects(providerFetch(url), {message:'HTTP 429'});
  assert.equal(request.mock.callCount(), 1);
  for (const other of ['https://b.invalid/', 'http://a.invalid/', 'https://a.invalid:8443/']) {
    assert.ok((await providerFetch(other)).ok);
  }
  advance(1);
  assert.ok((await providerFetch(url)).ok);
  assert.equal(request.mock.callCount(), 5);
});

test('HTTP dates and missing or malformed Retry-After use the proper deadlines', async t => {
  const advance = clock(t);
  const cases = [
    [503,new Date(start+23000).toUTCString(),23000],
    [429,undefined,30000], [503,undefined,5000], [429,'-1',30000], [503,'nonsense',5000]
  ];
  const request = t.mock.method(globalThis, 'fetch', async () => new Response());
  for (const [i,[status,header,delay]] of cases.entries()) {
    const url = 'https://case'+i+'.invalid/';
    request.mock.mockImplementationOnce(async () => fail(status, header));
    const err = {message:'HTTP '+status};
    await assert.rejects(providerFetch(url), err);
    advance(delay-1);
    await assert.rejects(providerFetch(url), err);
    advance(1);
    assert.ok((await providerFetch(url)).ok);
    assert.equal(request.mock.callCount(), 2*(i+1));
  }
});

test('concurrent responses cannot shorten a longer cooldown', async t => {
  const advance = clock(t);
  const url = 'https://race.invalid/';
  const request = t.mock.method(globalThis, 'fetch', async () => fail(503));
  request.mock.mockImplementationOnce(async () => fail(429,'90'));
  await Promise.all([assert.rejects(providerFetch(url),/HTTP 429/),assert.rejects(providerFetch(url),/HTTP 503/)]);
  advance(6000);
  await assert.rejects(providerFetch(url),/HTTP 429/);
  assert.equal(request.mock.callCount(),2);
});

test('the per-isolate map keeps at most 128 origins', async t => {
  clock(t);
  const {providerFetch: limited} = await import('./provider-http.mjs?capacity');
  const request = t.mock.method(globalThis, 'fetch', async () => fail(503));
  const check = i => assert.rejects(limited('https://host'+i+'.invalid/'), /HTTP 503/);
  for (let i=0; i<129; i++) await check(i);
  await check(128);
  await check(1);
  assert.equal(request.mock.callCount(),129);
  await check(0);
  assert.equal(request.mock.callCount(),130);
});
