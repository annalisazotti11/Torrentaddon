// Some indexes return a season-level hit and an explicit file table. Never
// derive a torrent file index from a list position or a service-specific id.
const validInt = x => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const indexOf = f => {
  const values = [f?.fileIdx,f?.file_idx,f?.fileIndex,f?.file_index]
    .filter(x => x != null).map(x => typeof x === 'string' && /^\d{1,8}$/.test(x) ? +x : x);
  return values.length && values.every(x => validInt(x) && x === values[0]) ? values[0] : null;
};
const invalid = /[\p{Cc}\p{Cf}]|(?:^|[\\/])\.\.(?:[\\/]|$)|(?:https?:|magnet:|www\.)|(?:^|[\W_])(?:trailer|extras?|preview|sample|bonus|specials?|featurette|teaser|password|camrip|telesync)(?:$|[\W_])/iu;
const normalize = s => s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/&/g,' and ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const yearClash = (s,t) => (s.match(/\b(?:19|20)\d\d\b/g)||[]).some(y =>
  t.year && +y !== t.year && y !== t.airedDate?.slice(0,4));

export function indexedEpisodes(row, files, target, verify) {
  if (!row || target?.type !== 'series' || !Number.isInteger(target.season) || target.season < 1 ||
      !Number.isInteger(target.episode) || target.episode < 1 || !Array.isArray(files) ||
      !files.length || files.length > 500 || !row.title || row.title.length > 450 ||
      row.fileIdx !== undefined || invalid.test(row.title) ||
      (row.movieId && row.movieId !== target.imdb)) return [];
  const folder = normalize(row.title.replace(/^\s*(?:\[[^\]]{1,50}\]\s*){1,3}/,''));
  // Require a title boundary and a single season. Never accept an episode
  // report as a season pack or borrow a language, runtime or size from a folder.
  const alias = target.aliases.map(normalize).filter(Boolean).sort((a,b)=>b.length-a.length)
    .find(a => folder.startsWith(a+' '));
  if (!alias) return [];
  const rest = folder.slice(alias.length+1);
  const marker = rest.match(/^(?:(?:19|20)\d{2} )?(?:(?:ita|eng|italian|complet[aoe]|multi) )*(?:s|season |stagione )(\d{1,2})(?: |$)/);
  if (!marker || +marker[1] !== target.season || yearClash(rest,target) ||
      /\b(?:e\d{1,3}|ep\d{1,3}|episodio|puntata|episode|\d{1,2}x\d+)\b/.test(rest) ||
      /\b(?:s\d{1,2}|season|stagione|\d{1,2}x\d+)\b/.test(rest.slice(marker[0].length))) return [];
  const indices = new Set(), found = [];
  const paths = new Set();
  for (const f of files) {
    const idx = indexOf(f);
    if (idx === null) {
      if (f && ['fileIdx','file_idx','fileIndex','file_index'].some(k=>f[k]!=null)) return [];
      continue;
    }
    if (indices.has(idx)) return [];
    indices.add(idx);
    const path = f.path ?? f.name ?? f.filename;
    const bytes = f.size_bytes ?? f.sizeBytes ?? f.bytes ?? f.size;
    if (typeof path !== 'string' || path.length > 650 || invalid.test(path) ||
        !validInt(bytes) || !bytes || (row.size > 0 && bytes > row.size)) continue;
    if (paths.has(path)) return [];
    paths.add(path);
    const parts = path.split(/[\\/]/);
    const title = parts.pop();
    if (!/\.(?:mkv|mp4|webm|mov|m4v|avi)$/i.test(title) ||
        (f.name && f.name !== path && f.name !== title) ||
        (f.filename && f.filename !== path && f.filename !== title) ||
        parts.some(p=>yearClash(normalize(p).replace(alias,''),target) ||
          [...normalize(p).matchAll(/\b(?:season |stagione |s)(\d{1,2})\b/g)].some(m=>+m[1]!==target.season))) continue;
    const match = verify({title},target,true);
    if (!match || !/\b(?:s\d{1,2} ?(?:e|ep|episode|episodio) ?\d{1,3}|\d{1,2}x\d{1,3}|(?:season|stagione) \d+ (?:ep|episodio|episode|puntata) \d+)\b/.test(match.remainder)) continue;
    const record = {title, hash:row.hash, source:row.source, seeders:row.seeders, fileIdx:idx, size:bytes};
    const seconds = f.durationSeconds ?? f.duration_seconds;
    if (validInt(seconds) && seconds > 0 && seconds <= 86400) record.durationSeconds = seconds;
    found.push(record);
  }
  return found.length <= 8 ? found : [];
}
