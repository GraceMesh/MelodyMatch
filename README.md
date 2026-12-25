# MelodyMatch

Paste a song link and get back songs that **sound** similar, matched on the audio rather than the lyrics. You can limit the results to one lyrics language.

## How it works
1. **Link → Spotify ID**: Spotify links are read directly. YouTube, Apple Music, Deezer, Tidal and other links are converted with [song.link](https://odesli.co) (free, no key).
2. **Audio similarity**: [Cyanite.ai](https://cyanite.ai) analyzes the track's audio and returns up to 100 similar-sounding Spotify tracks.
3. **Song details**: the Spotify Web API supplies the title, artist, cover and preview.
4. **Language filter**: lyrics come from [LRCLIB](https://lrclib.net) (free, no key), and `lang.js` detects their language. Songs that don't match are skipped until there are enough results.

## Setup
Requires Node 18+. There are no npm dependencies.

```bash
cp .env.example .env     # fill in keys
npm start                # http://localhost:3000
npm run demo             # placeholder results, no keys needed (UI testing)
```

### Keys you need
| Key | Where | Notes |
|---|---|---|
| `CYANITE_TOKEN` | cyanite.ai → Web app → Settings → API → Create integration | Paid API. Searching Spotify tracks may need a feature permission. Ask sales@cyanite.ai to enable "Similarity Search on Spotify". |
| `SPOTIFY_CLIENT_ID` / `SECRET` | developer.spotify.com/dashboard → Create app | Used only for titles, artists and covers. If omitted, the app falls back to Spotify oEmbed, which gives titles only and makes language detection weaker. |

## Deploy
Any Node host works, such as Render, Railway, Fly.io or a VPS. Set the env vars and run `npm start`.
The site is a PWA. On Android, once it's installed, it appears in the **Share** menu of Spotify and YouTube, so you can share a song straight into it.

## Limitations
- "Similar" means similar overall sound: melody, harmony, tempo, instruments and mood. No public API compares only the note-by-note melody across a whole catalog.
- Language comes from the lyrics in LRCLIB. Songs with no lyrics there have an unknown language and are left out when a language filter is set. Rare languages may return fewer results.
- Spotify no longer gives new apps 30-second preview URLs for most tracks, so the play button appears only when a preview exists.
