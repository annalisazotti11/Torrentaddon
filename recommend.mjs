import {publicMetadata} from './cinemeta.mjs';
// One expiring KV key per profile and IMDb title. No playheads, raw events,
// episode numbers, names or account credentials are persisted.
const retainSeconds = 90 * 86400;
const idPattern = /^tt\d{7,10}$/;
const acceptedType = type => type === 'movie' || type === 'series';
const catalogGenres = new Set([
  'Action', 'Adventure', 'Animation', 'Biography', 'Comedy', 'Crime', 'Documentary',
  'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Music', 'Musical', 'Mystery',
  'Romance', 'Sci-Fi', 'Sport', 'Thriller', 'War', 'Western'
]);
const posterHosts = new Set(['images.metahub.space', 'm.media-amazon.com',
  'image.tmdb.org', 'images-na.ssl-images-amazon.com', 'cinemeta.strem.io']);

function viewingPrefix(profile) {
  if (typeof profile !== 'string' || !/^[a-f\d]{1,128}$/i.test(profile)) throw new TypeError('Invalid profile');
  return 'pv1:' + profile.toLowerCase() + ':';
}

function titleId(type, id) {
  if (!acceptedType(type) || typeof id !== 'string') return null;
  if (idPattern.test(id)) return id;
  return type === 'series' ? /^(tt\d{7,10}):\d{1,5}:\d{1,6}$/.exec(id)?.[1] : null;
}

export async function recordViewing({env, profile, resource, type, id, extra}) {
  const title = titleId(type, id);
  if (!title) return false;
  const action = extra.get('action');
  const kv = env.TRACK_CACHE;
  const key = viewingPrefix(profile) + type + ':' + title;
  if (resource === 'library') {
    if (action === 'unwatched') {
      await kv.delete(key);
      return true;
    }
    if (action !== 'watched') return false;
  } else if (resource === 'player' && action === 'stop') {
    const values = [extra.get('currentTime'), extra.get('duration')];
    if (!values.every(x => /^\d{1,12}$/.test(x))) return false;
    const [position, duration] = values.map(Number);
    if (!duration || position > duration || position * 100 < duration * 85) return false;
  } else return false;

  // Nuvio can report the same stop twice. Coalesce repeats, including across
  // episodes of one show. A later watch renews this title's own expiry only.
  const now = Math.floor(Date.now() / 1000);
  const last = Number(await kv.get(key));
  if (last > 0 && now - last < 60) return false;
  await kv.put(key, String(now), {expirationTtl: retainSeconds});
  return true;
}

async function listWatched(kv, profile) {
  const prefix = viewingPrefix(profile);
  const found = [];
  let cursor;
  do {
    const page = await kv.list({prefix, ...(cursor ? {cursor} : {})});
    for (const {name, expiration} of page.keys) {
      if (!name.startsWith(prefix)) continue;
      const match = /^(movie|series):(tt\d{7,10})$/.exec(name.slice(prefix.length));
      if (match) found.push({key:name, type:match[1], id:match[2], expires:Number(expiration) || 0});
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return found;
}

export async function clearViewing({env, profile}) {
  const kv = env.TRACK_CACHE;
  const entries = await listWatched(kv, profile);
  for (let i=0; i<entries.length; i+=6) {
    await Promise.all(entries.slice(i,i+6).map(item => kv.delete(item.key)));
  }
  return entries.length;
}

async function cinemeta(url) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 2600);
  try {
    return await publicMetadata(url,{signal:abort.signal});
  } catch {
    // Drop an unavailable source. Other genre catalogs remain usable.
  } finally { clearTimeout(timer); }
  return null;
}

function strings(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return list.slice(0,20).map(v => typeof v === 'string' ? v.trim() : '').filter(Boolean);
}
function traits(m, fallback) {
  if (!m || typeof m !== 'object') return null;
  const genres = strings(m.genres ?? m.genre);
  const cast = strings(m.cast);
  const directors = strings(m.director ?? m.directors);
  if (Array.isArray(m.links)) {
    for (const link of m.links.slice(0,50)) {
      if (typeof link?.name !== 'string') continue;
      if (/^(actor|cast)$/i.test(link.category)) cast.push(link.name);
      if (/^directors?$/i.test(link.category)) directors.push(link.name);
      if (/^genres?$/i.test(link.category)) genres.push(link.name);
    }
  }
  if ([m.adult,m.isAdult,m.explicit,m.isExplicit,m.behaviorHints?.adult].some(v => /^(true|1|yes)$/i.test(v))
    || [m.certification,m.ageRating,m.mpaaRating,m.contentRating,m.rated].some(v => /^(?:NC-?17|(?:TV-)?MA|X{1,3}|R?18\+?|VM ?18|Adult|Explicit)$/i.test(String(v).trim()))
    || /\b(?:adult|adults only|xxx|porn(?:o|ographic)?|erotic[ao]?|hentai|explicit)\b/i.test([m.name,...genres].join(' '))) return null;
  if (!genres.length && fallback) genres.push(fallback);
  return {genres:[...new Set(genres.filter(g=>catalogGenres.has(g)))],
    cast:[...new Set(cast)].slice(0,8), directors:[...new Set(directors)].slice(0,4)};
}

function preview(m, type, genres) {
  const result = {id:m.id, type, name:m.name.trim().slice(0,200), genres};
  for (const key of ['releaseInfo','year','imdbRating','runtime']) {
    if (typeof m[key] === 'string' || Number.isFinite(m[key])) result[key] = String(m[key]).slice(0,40);
  }
  if (typeof m.description === 'string') result.description = m.description.slice(0,700);
  if (typeof m.poster === 'string') {
    try {
      const url = new URL(m.poster);
      if (url.protocol==='https:' && posterHosts.has(url.host) && !url.username && !url.password) result.poster = url.href;
    } catch { /* malformed artwork URL */ }
  }
  return result;
}

export async function suggestions({env, profile, type}) {
  if (!acceptedType(type)) return [];
  const now = Date.now()/1000;
  const history = (await listWatched(env.TRACK_CACHE, profile))
    .filter(row=>row.expires>now).sort((a,b)=>b.expires-a.expires);
  if (!history.length) return [];
  const seen = new Set(history.map(row=>row.id));

  // Three from the requested medium, with room for a recent crossover.
  const same = history.filter(row=>row.type===type);
  const other = history.filter(row=>row.type!==type);
  const seeds = [...same.slice(0,3),...other.slice(0,4),...same.slice(3,4)].slice(0,4);
  const interests = {genres:new Map(), cast:new Map(), directors:new Map()};
  const details = await Promise.all(seeds.map(row =>
    cinemeta('https://v3-cinemeta.strem.io/meta/'+row.type+'/'+row.id+'.json')));
  for (let i=0; i<seeds.length; i++) {
    const seed = seeds[i], m = details[i]?.meta;
    if (m?.id!==seed.id || (m.type && m.type!==seed.type)) continue;
    const info = traits(m);
    if (!info) continue;
    const weight = (seed.type===type ? 1 : 0.65) * Math.pow(0.5, (now+retainSeconds-seed.expires)/(30*86400));
    for (const [field, group] of Object.entries(interests)) {
      for (const term of info[field]) group.set(term, (group.get(term)||0) + weight);
    }
  }
  const favorite = [...interests.genres].sort((a,b)=>b[1]-a[1]).slice(0,2).map(([g])=>g);
  if (!favorite.length && !interests.cast.size && !interests.directors.size) return [];
  if (favorite.length<2) favorite.push(null);
  const catalogs = await Promise.all(favorite.map(g=>cinemeta(
    'https://v3-cinemeta.strem.io/catalog/'+type+'/top'+(g?'/genre='+encodeURIComponent(g):'')+'.json')));
  if (!catalogs.some(row=>row?.metas?.length)) {
    // Match actual genre and credits even when the filtered catalog is down.
    const popular=await cinemeta('https://v3-cinemeta.strem.io/catalog/'+type+'/top.json');
    if(popular?.metas?.length)catalogs.push(popular);
    else {
      const pool=type==='movie'?['1375666','2543164','3659388','0109830','0133093','0110357']:
        ['4574334','1475582','0411008','3230854','0141842','0944947'];
      const related=await Promise.all(pool.filter(id=>!seen.has('tt'+id)).map(async id=>{
        const data=await cinemeta('https://v3-cinemeta.strem.io/meta/'+type+'/tt'+id+'.json');
        return data?.meta?.id==='tt'+id?data.meta:null;
      }));
      catalogs.push({metas:related.filter(Boolean)});
    }
  }
  const ranked = new Map();
  for (const [page, data] of catalogs.entries()) {
    if (!Array.isArray(data?.metas)) continue;
    for (const [position,m] of data.metas.slice(0,100).entries()) {
      if (!idPattern.test(m?.id) || seen.has(m.id) || (m.type && m.type!==type)
        || typeof m.name!=='string' || !m.name.trim()) continue;
      if (Date.parse(m.released)>now*1000 || Number(m.year)>new Date(now*1000).getUTCFullYear()) continue;
      const info = traits(m, favorite[page]);
      if (!info) continue;
      let affinity = 0;
      for (const name of info.genres) affinity += interests.genres.get(name) || 0;
      for (const name of info.cast) affinity += 1.4 * (interests.cast.get(name)||0);
      for (const name of info.directors) affinity += 2.4 * (interests.directors.get(name)||0);
      if (!affinity) continue;
      const rating = Math.min(10,Math.max(0,Number(m.imdbRating)||0));
      const score = affinity + 0.55/(1+position/20) + rating*0.04;
      if (!ranked.has(m.id) || ranked.get(m.id).score < score) ranked.set(m.id,{score,m,genres:info.genres});
    }
  }
  return [...ranked.values()].sort((a,b)=>b.score-a.score).slice(0,10)
    .map(row=>preview(row.m,type,row.genres));
}
