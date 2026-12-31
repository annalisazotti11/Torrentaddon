import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {sourceCatalog} from './index.mjs';

// All external services are mocked. Neither names nor sizes distinguish the
// short file from the feature, so a size/keyword heuristic alone cannot pass.
function element(id, ...children) {
  const data = Buffer.concat(children.map(value => Buffer.from(value)));
  assert.ok(data.length < 127);
  return Buffer.concat([Buffer.from(id, 'hex'), Buffer.of(128 + data.length), data]);
}
function prefix(seconds) {
  const ticks = Buffer.alloc(8);
  ticks.writeDoubleBE(seconds * 1000);
  const audio = element('ae', element('83', [2]), element('86', 'A_AAC'), element('22b59c', 'ita'));
  return Buffer.concat([
    element('1a45dfa3', element('4282', 'matroska')), Buffer.from('18538067ff', 'hex'),
    element('1549a966', element('4489', ticks)), element('1654ae6b', audio)
  ], 65536);
}

function setup(t, start, lengths, {
  series = false, episode = 2, queued = false, runtime = '100 min', titles = [], filenames = [], tvmaze = false
} = {}) {
  const config = {
    ...Object.fromEntries(sourceCatalog().publicSources.map(x => ['ENABLE_' + x.name.toUpperCase(), 'false'])),
    ENABLE_TRACK_PROBE: 'true', TORBOX_SEARCH_API_KEY: 'test-key', DEEPSEARCH_TOKEN: 'test',
    ENABLE_KNABEN: 'true', ENABLE_TVMAZE: String(tvmaze), OFFICIAL_IN_STREAMS: 'false',
    MAX_QUERIES: '1', TRACK_FOREGROUND_CHECKS: queued ? '1' : '4'
  };
  const cache = new Map(), kv = new Map(), jobs = [], pending = [], reads = [];
  const original = globalThis.caches;
  globalThis.caches = {default: {
    async match(key) { return cache.get(key)?.clone(); },
    async put(key, response) { cache.set(key, response.clone()); }
  }};
  t.after(() => {
    if (original === undefined) delete globalThis.caches;
    else globalThis.caches = original;
  });
  if (queued) {
    config.TRACK_CACHE = {
      async get(key) { return JSON.parse(kv.get(key) ?? 'null'); },
      async put(key, value) { kv.set(key, value); }
    };
    config.TRACK_JOBS = {async send(body) { jobs.push(JSON.parse(JSON.stringify(body))); }};
  }
  const path = series ? 'series/tt1234567:1:' + episode : 'movie/tt1234567';
  const title = 'Example.' + (series ? 'S01E' + String(episode).padStart(2, '0') : '2022') + '.1080p.WEB-DL';
  const airdate = '2022-04-04';
  const mazeRequests = [];
  const meta = {name: 'Example', releaseInfo: '2022', runtime};
  if (series) meta.videos = [
    {season: 1, episode: 1, released: airdate + 'T20:00:00Z', ...(tvmaze ? {} : {runtime: '100 min'})},
    {season: 1, episode: 2, runtime: '45 min'}
  ];
  const size = 1_500_000_000;
  const hashes = lengths.map((_, i) => (start + i).toString(16).padStart(40, '0'));
  const catalog = hashes.map((hash, id) => ({
    id, hash, download_present: true, download_finished: true,
    files: [{id: 0, size, short_name: filenames[id] ?? title + '.mkv'}]
  })).filter(item => lengths[item.id] !== null);
  const answer = data => Response.json({success: true, data});
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'v3-cinemeta.strem.io') return Response.json({meta});
    if (tvmaze && url.hostname === 'api.tvmaze.com') {
      mazeRequests.push(url.pathname);
      if (url.pathname === '/lookup/shows' && url.searchParams.get('imdb') === 'tt1234567')
        return Response.json({id: 99991, name: 'Example', premiered: airdate, externals: {imdb: 'tt1234567'}});
      if (url.pathname === '/shows/99991/episodebynumber' && url.searchParams.get('season') === '1' &&
          url.searchParams.get('number') === '1')
        return Response.json({id: 99992, season: 1, number: 1, airdate, runtime: 62});
    }
    if (url.hostname === 'api.knaben.org')
      return Response.json({hits: hashes.map((hash, id) => ({hash, title: titles[id] ?? title, size}))});
    if (url.pathname.endsWith('/mylist')) return answer(catalog);
    if (url.pathname.endsWith('/requestdl')) return answer('https://edge.tb-cdn.st/' + url.searchParams.get('torrent_id'));
    if (url.hostname === 'edge.tb-cdn.st') {
      const id = Number(url.pathname.slice(1));
      reads.push(id);
      if (lengths[id] === 'unavailable') throw new Error('test-probe-failure');
      return new Response(prefix(lengths[id]), {
        status: 206, headers: {'Content-Range': 'bytes 0-65535/' + size}
      });
    }
    return Response.json({});
  });
  async function search() {
    const reply = await worker.fetch(new Request('https://example.invalid/test/stream/' + path + '.json'),
      config, {waitUntil(task) { pending.push(task); }});
    await Promise.all(pending.splice(0));
    const {streams} = await reply.json();
    assert.doesNotMatch(JSON.stringify(streams), /test-key|tb-cdn|test-probe-failure/);
    return new Map(streams.map(row => [hashes.indexOf(row.infoHash), row.behaviorHints]));
  }
  async function drain() {
    for (let n = 0; jobs.length && n < 20; n++)
      await worker.queue({messages: [{body: jobs.shift()}]}, config);
    assert.equal(jobs.length, 0, 'background processing should finish');
  }
  return {search, drain, cache, reads, mazeRequests};
}

test('movie: remove a two-minute file, preserve a 98-minute file and availability without a probe', async t => {
  const {search} = setup(t, 1000, [120, 5880, null, 'unavailable']);
  const results = await search();
  assert.equal(results.has(0), false);
  assert.equal(results.get(1)?.duration, 5880);
  for (const id of [2, 3]) {
    assert.ok(results.has(id));
    assert.equal(results.get(id).duration, undefined, 'never copy catalog minutes into actual file duration');
  }
});

test('cached searches reflect background runtime checks, even after the response cache expires', async t => {
  const {search, drain, cache, reads} = setup(t, 2000, [5820, 120, 5880, null], {queued: true});
  await search();
  assert.ok(cache.size > 0);
  await drain();
  assert.ok(reads.includes(1) && reads.includes(2));
  for (const cold of [false, true]) {
    if (cold) cache.clear();
    const results = await search();
    assert.equal(results.get(0)?.duration, 5820);
    assert.equal(results.has(1), false);
    assert.equal(results.get(2)?.duration, 5880);
    assert.ok(results.has(3));
  }
});

test('a short copy rejected in the foreground does not reappear after background verification', async t => {
  const {search, drain, cache} = setup(t, 6000, [120, null], {queued: true});
  const initial = await search();
  assert.equal(initial.has(0), false);
  assert.ok(initial.has(1));
  await drain();
  cache.clear();
  const refreshed = await search();
  assert.equal(refreshed.has(0), false);
  assert.ok(refreshed.has(1));
});

test('series: match runtime to the requested episode, independent of other episodes and series average', async t => {
  const {search} = setup(t, 3000, [120, 2700, null, 1200], {series: true});
  const results = await search();
  assert.equal(results.has(0), false);
  assert.equal(results.get(1)?.duration, 2700);
  assert.ok(results.has(2));
  assert.equal(results.has(3), false, '20 minutes is shorter than this episode even if a series average would allow it');
});

test('a two-minute short film remains available when the catalog agrees', async t => {
  const {search} = setup(t, 4000, [120], {runtime: '2 min'});
  const results = await search();
  assert.equal(results.get(0)?.duration, 120);
});

test('an older release and labeled teaser are still excluded without file data', async t => {
  const titles = ['Example.1984.1080p.WEB-DL', 'Example.2022.1080p.Teaser.2', 'Example.2022.1080p.WEB-DL'];
  const {search} = setup(t, 5000, [null, null, null], {titles});
  const results = await search();
  assert.equal(results.has(0), false);
  assert.equal(results.has(1), false);
  assert.ok(results.has(2));
});

test('TVmaze supplies episode minutes when Cinemeta already has the date but only a series average', async t => {
  const {search, mazeRequests} = setup(t, 7000, [61, 110, 152, 2].map(minutes => minutes * 60), {
    series: true, episode: 1, runtime: '60 min', tvmaze: true
  });
  const results = await search();
  assert.ok(mazeRequests.includes('/shows/99991/episodebynumber'));
  assert.deepEqual([...results.keys()], [0]);
  assert.equal(results.get(0).duration, 61 * 60);
});

test('a movie in the library cannot masquerade as an episode even when neither duration can be read', async t => {
  const {search} = setup(t, 8000, ['unavailable', 'unavailable'], {
    series: true, episode: 1, filenames: ['Example.And.The.Stone.2001.1080p.mkv', 'Example.S01E01.1080p.mkv']
  });
  const results = await search();
  assert.deepEqual([...results.keys()], [1]);
  assert.equal(results.get(1).duration, undefined);
});
