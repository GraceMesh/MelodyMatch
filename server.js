// MelodyMatch — zero-dependency Node 18+ server.
// Paste a song link -> get songs that SOUND similar (audio-based, not lyrics),
// optionally filtered to a chosen lyrics language.
//
// Pipeline:
//   link --(Odesli/song.link)--> Spotify track ID
//        --(Cyanite.ai audio similarity)--> similar Spotify track IDs
//        --(Spotify Web API)--> title / artist / cover / preview
//        --(LRCLIB lyrics + local detector)--> language filter

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectLanguage, LANGUAGES } from './lang.js';

const __dir = dirname(fileURLToPath(import.meta.url));
await loadDotEnv(join(__dir, '.env'));

const PORT = process.env.PORT || 3000;
const CYANITE_TOKEN = process.env.CYANITE_TOKEN;
const SPOTIFY_ID = process.env.SPOTIFY_CLIENT_ID;
const SPOTIFY_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const DEMO = process.env.DEMO === '1' || !CYANITE_TOKEN;
const UA = 'MelodyMatch/1.0 (https://github.com/your-name/melodymatch)';

// ---------- helpers ----------
async function loadDotEnv(path) {
  try {
    const txt = await readFile(path, 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env */ }
}

const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) return hit.val;
  const val = await fn();
  cache.set(key, { val, exp: Date.now() + ttlMs });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return val;
}

async function getJSON(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) } });
  if (!res.ok) throw Object.assign(new Error(`${res.status} from ${new URL(url).host}`), { status: res.status });
  return res.json();
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); }
  }));
  return out;
}

// ---------- 1. Link -> Spotify track ID ----------
async function resolveToSpotifyId(link) {
  link = String(link || '').trim();
  const direct = link.match(/(?:open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/);
  if (direct) return direct[1];
  if (!/^https?:\/\//.test(link)) throw userErr('Please paste a full song link (Spotify, YouTube, Apple Music, Deezer…).');

  // song.link converts YouTube / Apple Music / Deezer / Tidal / etc. links to Spotify.
  const data = await cached('odesli:' + link, 864e5, () =>
    getJSON('https://api.song.link/v1-alpha.1/links?url=' + encodeURIComponent(link)));
  const sp = data.linksByPlatform?.spotify?.entityUniqueId; // "SPOTIFY_SONG::<id>"
  if (!sp) throw userErr("Couldn't find this song on Spotify. Try a different link.");
  return sp.split('::')[1];
}

// ---------- 2. Audio similarity (Cyanite) ----------
const SIMILAR_QUERY = `
query Similar($id: ID!, $first: Int!) {
  spotifyTrack(id: $id) {
    __typename
    ... on Error { message }
    ... on Track {
      id
      similarTracks(first: $first, target: { spotify: {} }) {
        __typename
        ... on SimilarTracksError { code message }
        ... on SimilarTracksConnection { edges { node { id } } }
      }
    }
  }
}`;

async function similarSpotifyIds(spotifyId, first) {
  return cached(`sim:${spotifyId}:${first}`, 864e5, async () => {
    const data = await getJSON('https://api.cyanite.ai/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CYANITE_TOKEN}` },
      body: JSON.stringify({ query: SIMILAR_QUERY, variables: { id: spotifyId, first } }),
    });
    if (data.errors?.length) throw new Error('Cyanite: ' + data.errors[0].message);
    const t = data.data?.spotifyTrack;
    if (!t || t.message) throw userErr(t?.message || 'Cyanite could not analyse this track.');
    const s = t.similarTracks;
    if (s.__typename !== 'SimilarTracksConnection') throw userErr('Cyanite: ' + (s.message || s.code));
    return s.edges.map(e => e.node.id).filter(id => id !== spotifyId);
  });
}

// ---------- 3. Track metadata (Spotify) ----------
let spToken = { value: null, exp: 0 };
async function spotifyToken() {
  if (spToken.value && spToken.exp > Date.now()) return spToken.value;
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: 'Basic ' + Buffer.from(`${SPOTIFY_ID}:${SPOTIFY_SECRET}`).toString('base64'),
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error('Spotify auth failed: ' + res.status);
  const j = await res.json();
  spToken = { value: j.access_token, exp: Date.now() + (j.expires_in - 60) * 1000 };
  return spToken.value;
}

async function trackMeta(id) {
  return cached('meta:' + id, 864e5, async () => {
    const url = `https://open.spotify.com/track/${id}`;
    if (SPOTIFY_ID && SPOTIFY_SECRET) {
      try {
        const t = await getJSON(`https://api.spotify.com/v1/tracks/${id}`,
          { headers: { Authorization: 'Bearer ' + await spotifyToken() } });
        return {
          id, url, title: t.name, artist: t.artists.map(a => a.name).join(', '),
          album: t.album?.name, cover: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url,
          durationSec: Math.round(t.duration_ms / 1000), preview: t.preview_url || null,
        };
      } catch (e) { console.warn('Spotify meta failed for', id, e.message); }
    }
    // Fallback: oEmbed (no key, but title only — no artist).
    const o = await getJSON('https://open.spotify.com/oembed?url=' + encodeURIComponent(url));
    return { id, url, title: o.title, artist: '', cover: o.thumbnail_url, preview: null };
  });
}

// ---------- 4. Lyrics language (LRCLIB) ----------
async function lyricsLanguage(meta) {
  return cached('lang:' + meta.id, 7 * 864e5, async () => {
    const q = new URLSearchParams({ track_name: meta.title });
    if (meta.artist) q.set('artist_name', meta.artist.split(',')[0]);
    let hits;
    try { hits = await getJSON('https://lrclib.net/api/search?' + q); } catch { return null; }
    const hit = hits.find(h => h.plainLyrics) || hits.find(h => h.instrumental);
    if (!hit) return null;
    if (hit.instrumental) return 'instrumental';
    return detectLanguage(hit.plainLyrics);
  });
}

// ---------- Main search ----------
async function findSimilar({ url, language = 'any', limit = 12 }) {
  limit = Math.max(1, Math.min(30, Number(limit) || 12));
  if (DEMO) return demoResults(url, language, limit);

  const seedId = await resolveToSpotifyId(url);
  const seed = await trackMeta(seedId);
  seed.language = await lyricsLanguage(seed);

  const wantLang = language !== 'any';
  const ids = await similarSpotifyIds(seedId, wantLang ? 100 : Math.min(100, limit + 5));

  const results = [];
  let checked = 0;
  // Process in small batches so we can stop early once we have enough matches.
  for (let i = 0; i < ids.length && results.length < limit; i += 10) {
    const batch = await mapLimit(ids.slice(i, i + 10), 5, async (id) => {
      try {
        const m = await trackMeta(id);
        // Always detect so each result can show a language badge.
        return { ...m, language: await lyricsLanguage(m) };
      } catch { return null; }
    });
    for (const m of batch) {
      if (!m) continue;
      checked++;
      if (wantLang && m.language !== language) continue;
      results.push({ ...m, rank: ids.indexOf(m.id) + 1 });
      if (results.length >= limit) break;
    }
  }
  return { seed, results, checked, poolSize: ids.length, language };
}

function demoResults(url, language, limit) {
  const langs = ['en', 'es', 'pt', 'fr', 'ko', 'ja', 'it', 'de'];
  const all = Array.from({ length: 40 }, (_, i) => ({
    id: 'demo' + i, url: 'https://open.spotify.com', title: `Demo track ${i + 1}`,
    artist: 'Demo artist', cover: null, preview: null,
    language: langs[i % langs.length], rank: i + 1,
  }));
  const results = all.filter(t => language === 'any' || t.language === language).slice(0, limit);
  return {
    demo: true,
    seed: { title: 'Your song (demo)', artist: url, language: 'en', cover: null },
    results, checked: all.length, poolSize: all.length, language,
  };
}

function userErr(msg) { return Object.assign(new Error(msg), { user: true }); }

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/api/languages') return send(res, 200, { languages: LANGUAGES, demo: DEMO });

    if (u.pathname === '/api/similar' && req.method === 'POST') {
      let body = '';
      for await (const c of req) { body += c; if (body.length > 1e4) throw userErr('Request too large'); }
      const params = JSON.parse(body || '{}');
      return send(res, 200, await findSimilar(params));
    }

    // static files
    const file = u.pathname === '/' ? 'index.html' : u.pathname.replace(/^\/+/, '');
    if (file.includes('..')) return send(res, 400, 'Bad path', 'text/plain');
    const buf = await readFile(join(__dir, 'public', file)).catch(() => null);
    if (!buf) return send(res, 404, 'Not found', 'text/plain');
    return send(res, 200, buf, MIME[extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    send(res, e.user ? 400 : 502, { error: e.user ? e.message : 'Something went wrong talking to a music service. Please try again.' });
  }
});

server.listen(PORT, () => {
  console.log(`MelodyMatch running on http://localhost:${PORT}`);
  if (DEMO) console.log('⚠  DEMO mode (no CYANITE_TOKEN set) — results are placeholders.');
});
