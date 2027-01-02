// Metadata only, for authorised media. No debrid credentials or user settings.
// The Worker still verifies each title, inspects tracks and deduplicates results.
const config = btoa(JSON.stringify({providers: [], preferred_languages: ['italian']}))
  .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const base = 'https://cauldron.forthewizards.uk/' + config + '/stream/';
const maxBytes = 1024 * 1024;
const italian = /^(?:it|ita|italian|italiano)$/;
const english = /^(?:en|eng|english|inglese)$/;
const language = w => italian.test(w) || english.test(w)
  || /^(?:deu|ger|fra|fre|spa|esp|rus|por|jpn|jap|chi|zho|kor|pol|nl|fr|de|es|ja|pt)$/.test(w);
const subtitle = /^(?:sub.*|sottotitol.*|forced|forzat[ioae]|(?:hard|soft|multi)subs?\w*|vos?ita)$/;
const secondary = /^(?:commentary|commentaires?|kommentar|audiodescription|captions?|didascali[ae]|cc|sdh|srt|(?:web)?vtt|pgs|ass|ssa|vobsub)$/;
const audio = /^(?:audio|dub|dubbed|doppiat[oa]|doppiaggio)$/;
const negative = /^(?:no|non|senza|not|esclus[oa]|without)$/;
const pack = /(?:📦|\b(?:packs?|box[ .-]*set|complete\w*|complet[aoie]|collection|collezione|cofanetto|stagioni|seasons|saga|duolog\w*|trilog\w*|quadrilog\w*|anthology|raccolta|multi[ .-]*episode)\b)/i;
const invalidFile = /\.(?:srt|vtt|ass|sub$|idx|nfo|txt|pdf|zip|7z|rar|r\d\d|iso|exe|bat|cmd|msi|lnk|url|js|mp3|flac|m4a|torrent)\b/i;
const episode = /\b(?:s(\d{1,2})\s*(?:e|ep|episode|episodio)\s*(\d{1,3})|(\d{1,2})x(\d{1,3})|(?:season|stagione)\s+(\d{1,2})\s+(?:ep|episode|episodio|puntata)\s+(\d{1,3}))\b/gi;

// Keep the same five optional slots and use only aliases that the release
// verifier already accepts. Share the slots among up to three Italian titles.
// When the title is international, vary the audio keyword instead.
export function italianLookupTerms(target, normal) {
  const [main] = target.aliases;
  const valid = name => typeof name === 'string' && normal(name).length >= 2 &&
    !/[\p{Cc}\p{Cf}]|:\/\/|magnet:\?/iu.test(name) && target.aliases.includes(name);
  if (!valid(main)) return [];
  const series = target.type === 'series';
  const pad = n => String(n).padStart(2, '0');
  const suffix = series ? 'S'+pad(target.season)+'E'+pad(target.episode) : target.year;
  const alt = series ? target.season+'x'+pad(target.episode) : suffix;
  const term = (name, code, hint) => [name.trim(),code,hint].filter(Boolean).join(' ');
  const seen = new Set([normal(main)]), local = [];
  for (const name of [target.italianName, ...(target.italianAliases || [])]) {
    if (!valid(name) || seen.has(normal(name))) continue;
    seen.add(normal(name));
    local.push(name);
  }
  // Never send a truncated title without its year / episode. If all Italian
  // names are too long, leave these optional slots unused as before.
  const short = local.filter(name => term(name,suffix).length <= 110);
  if (local.length && !short.length) return [];
  const first = short[0] || main;
  const hint = short.length ? '' : 'ITA';
  const withE = first.replace(/\s*&\s*/g,' e ');
  const second = short[1] || (withE !== first && valid(withE) ? withE : first);
  const otherHint = second === main ? 'ITALIAN' : '';
  const extra = code => {
    const q = term(second,code,otherHint);
    return q.length <= 110 ? q : term(first,code,hint);
  };
  const primary = term(first,suffix,hint);
  return [primary,term(first,alt,hint),extra(suffix),extra(alt),short[2] ? term(short[2],suffix) : primary];
}

function mediaId(target) {
  if (typeof target?.imdb !== 'string' || !/^tt\d{6,12}$/.test(target.imdb)
      || !Array.isArray(target.aliases) || !target.aliases.length) return null;
  if (target.type === 'movie' && Number.isInteger(target.year)
      && target.year >= 1900 && target.year <= 2099) return target.imdb;
  if (target.type === 'series' && Number.isInteger(target.season)
      && target.season >= 0 && target.season <= 99 && Number.isInteger(target.episode)
      && target.episode >= 1 && target.episode <= 999)
    return target.imdb + ':' + target.season + ':' + target.episode;
  return null;
}

// Scan only the normalised suffix returned by verifyRelease. Group adjacent
// language codes so that "ENG SUB ITA FRA" and "ENG ITA SUBS" do not create an
// Italian audio hint. No filename hint is treated as a measured track.
export function langTags(suffix) {
  // Keep the "audio" in these labels from opening a new list of dubs.
  const words = suffix
    // Split whole compound labels only. Keep the existing rules for negative
    // markers, subtitle lists, and descriptive/commentary tracks.
    .replace(/\bitaeng\b/g,'ita eng').replace(/\bengita\b/g,'eng ita')
    .replace(/\b(audio|dub|dubbed)(ita|eng|italian|italiano|english|inglese)\b/g,'$1 $2')
    .replace(/\b(ita|eng|italian|italiano|english|inglese)(audio|dub|dubbed)\b/g,'$1 $2')
    .replace(/\b(?:audio ?(?:descriptions?|descrizion[ei])|descrizione audio|described audio)\b/g,'audiodescription')
    .replace(/\b(?:(?:directors? (?:s )?)?(?:audio )?commentar(?:y|ies)|(?:audio )?comment[oi](?: audio)?(?: del regista)?)\b/g,'commentary')
    .replace(/\b(?:closed ?caption(?:s|ing)?|sottotitoli per (?:i )?non udenti)\b/g,'cc')
    .split(' ');
  let blocked = false, explicit = false, it = false, en = false, multi = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (subtitle.test(word) || secondary.test(word) || negative.test(word)) {
      blocked = true;
      explicit = false;
    } else if (audio.test(word)) {
      blocked = negative.test(words[i-1]) || secondary.test(words[i-1]);
      explicit = !blocked;
    } else if (!blocked && /^(?:multi(?:audio|\d{1,2})?|dual(?:audio)?)$/.test(word)) {
      if (!subtitle.test(words[i+1]) && !secondary.test(words[i+1])) multi = true;
    } else if (!blocked && language(word)) {
      const start = i;
      while (language(words[i+1]) || (/^(and|e)$/.test(words[i+1]) && language(words[i+2]))) {
        i += language(words[i+1]) ? 1 : 2;
      }
      const next = words[i+1];
      const introducesList = language(words[i+2]) || /^(?:in|italiani|inglesi)$/.test(words[i+2]);
      // "ENG ITA SRT" labels just the Italian track. "ENG SRT ITA" puts
      // its language after the role instead. Generic SUBS can label a list.
      const end = secondary.test(next) && !introducesList ? i - 1 : i;
      // In "ITA SUB ENG" the marker introduces a separate subtitle list.
      // In "Italian subtitles" the marker describes the preceding language.
      if (subtitle.test(next) && !introducesList
          && !(explicit && audio.test(words[start-1]) && !language(words[start-2]))
          && !/^(?:sub(?:s|bed)?|(?:hard|soft)sub)(?:ita|eng)$/.test(next)) continue;
      if (negative.test(next) && /^(?:disponibile|available|presente)$/.test(words[i+2])) continue;
      // Short "it" and "en" are common words. Require an audio label or a list.
      if (start === i && word.length === 2 && !explicit && !audio.test(next)) continue;
      for (let n = start; n <= end; n++) {
        it ||= italian.test(words[n]);
        en ||= english.test(words[n]);
      }
    }
  }
  return [it && 'ITA?', en && 'ENG?', multi && 'MULTI?'].filter(Boolean).join('+') || 'audio non verificato';
}

function matchesTarget(suffix, target) {
  if (!suffix || !langTags(suffix).includes('ITA?') || pack.test(suffix)) return false;
  const years = suffix.match(/\b(?:19|20)\d{2}\b/g) || [];
  const codes = [...suffix.matchAll(episode)];
  if (target.type === 'movie')
    return !codes.length && !/\b(?:s\d{1,2}|stagione|season|episodio|episode)\b/.test(suffix)
      && years.length === 1 && Number(years[0]) === target.year;
  if (codes.length !== 1 || years.some(y => Number(y) !== target.year && y !== target.airedDate?.slice(0,4))) return false;
  const m = codes[0];
  if (Number(m[1] || m[3] || m[5]) !== target.season
      || Number(m[2] || m[4] || m[6]) !== target.episode) return false;
  const tail = suffix.slice(m.index + m[0].length).trim();
  // Normalised dots, dashes and '+' all become spaces in verifyRelease.
  return !/^(?:(?:to|through|a|al|e|ep|x|episodio|episode)\s*)?\d{1,3}\b/.test(tail)
    && !/\b(?:s\d{1,2}|e\d{1,3}|ep\d{1,3}|stagione|season|episodi|episodes)\b/.test(tail);
}

function readRow(row, target, verifyRelease) {
  if (!row || typeof row.infoHash !== 'string' || !/^[a-f0-9]{40}$/i.test(row.infoHash)
      || /^0+$/.test(row.infoHash) || typeof row.name !== 'string' || row.name.length > 200
      || !/\bCauldron\b.*\bP2P$/i.test(row.name) || pack.test(row.name)
      || row.url != null || row.externalUrl != null || row.ytId != null
      || row.fileIdx !== undefined && row.fileIdx !== 0) return null;
  const raw = row.title ?? row.description;
  if (typeof raw !== 'string' || raw.length > 1024 || pack.test(raw.replace(/_/g, ' '))
      || row.description != null && row.description !== raw) return null;
  const [first, ...fields] = raw.split(/\r?\n/);
  const title = first.trim();
  const hints = row.behaviorHints || {};
  if (!title || title.length > 384 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/]|magnet:|https?:|www\./iu.test(title)
      || invalidFile.test(title) || hints.filename != null && hints.filename !== title
      || fields.some(line => !/^(?:Quality: [^\r\n]{1,60}|Seeds: \d{1,8}|Size: \d{1,5}(?:\.\d{1,2})? [GM]B)$/.test(line))) return null;
  const matched = verifyRelease({title}, target, true);
  if (!matched || !matchesTarget(matched.remainder, target)) return null;
  // Cauldron writes binary units as "GB" and "MB" in its display field.
  const sizes = fields.filter(line => line.startsWith('Size: '));
  if (sizes.length !== 1) return null;
  const [, amount, unit] = sizes[0].split(' ');
  const size = Math.round(Number(amount) * 1024 ** (unit === 'GB' ? 3 : 2));
  if (!Number.isSafeInteger(size) || size <= 0) return null;
  const n = hints.seeders ?? Number(fields.find(line => line.startsWith('Seeds: '))?.slice(7));
  const seeders = Number.isSafeInteger(n) && n >= 0 && n <= 1e6 ? n : 0;
  return {title, hash:row.infoHash.toLowerCase(), size, seeders, source:'Cauldron IT',
    ...(row.fileIdx === 0 ? {fileIdx:0} : {})};
}

export function parseCauldronIT(payload, target, verifyRelease) {
  if (!mediaId(target) || !Array.isArray(payload?.streams)) return [];
  const rows = new Map();
  for (const stream of payload.streams.slice(0, 250)) {
    const row = readRow(stream, target, verifyRelease);
    if (!row) continue;
    if (!rows.has(row.hash)) rows.set(row.hash, row);
    else if (rows.get(row.hash)?.title !== row.title) rows.set(row.hash, null);
  }
  return [...rows.values()].filter(Boolean);
}

async function boundedJSON(response) {
  if (!response.ok || response.redirected || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')
      || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, {stream:true});
    }
  } finally { reader.releaseLock(); }
}

export async function searchCauldronIT(target, providerFetch, verifyRelease) {
  const id = mediaId(target);
  if (!id) return [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5200);
  try {
    const response = await providerFetch(base + target.type + '/' + id + '.json', {
      headers:{Accept:'application/json'}, redirect:'error', signal:ctrl.signal
    });
    return parseCauldronIT(await boundedJSON(response), target, verifyRelease);
  } finally { clearTimeout(timer); }
}
