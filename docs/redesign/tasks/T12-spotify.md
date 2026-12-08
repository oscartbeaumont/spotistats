# T12 Spotify service

**Phase:** 2 · **Depends on:** T10, T11 · **Read:** ARCHITECTURE §6, issue #118, existing `src/server/spotify.ts` and `src/client/spotify.ts`

## Goal

Move every Spotify capability server-side behind the `MusicService` interface. The browser never talks to Spotify again.

## Files

- `src/server/services/spotify/index.ts`: the `MusicService` implementation
- `src/server/services/spotify/schemas.ts`: reuse and move the schemas from `src/client/spotify.ts` and `src/server/spotify.ts` (playlist `item`/`track` handling, decode-per-entry tolerance, currently-playing)
- tests with recorded fictional fixtures (reuse `.cdp/fixtures.ts` shapes)

## Capabilities to implement

- **auth:** read scopes `user-read-email user-read-private user-read-recently-played user-top-read user-read-currently-playing playlist-read-private playlist-read-collaborative user-library-read user-follow-read`; write scopes `playlist-modify-private playlist-modify-public user-library-modify user-follow-modify ugc-image-upload`. Identity from `/v1/me`.
- **history:** `GET /v1/me/player/recently-played?limit=50&after=<cursor>`; next cursor is the max `played_at` in ms. Normalise to start time (`played_at - duration_ms`), precision `exact`, `sourcePlayId = <track id>:<played_at ms>`.
- **nowPlaying:** `/v1/me/player/currently-playing`, cached 10s per identity in memory.
- **top:** `/v1/me/top/{tracks|artists}?time_range=short_term|medium_term|long_term`; albums are derived from top tracks (Spotify has no top albums).
- **libraryRead:** playlists (`/v1/me/playlists`), items (keep the existing note: use the legacy `/playlists/{id}/tracks` alias so followed playlists can be read), liked (`/v1/me/tracks`), albums (`/v1/me/albums`), artists (`/v1/me/following?type=artist`, cursor-paged).
- **libraryWrite:** create playlist (`POST /v1/me/playlists`), add items (100 per call, ordered), like tracks (`PUT /v1/me/library` or `/v1/me/tracks`, whichever the current API documents; check), save albums, follow artists.
- **catalog:** `byIsrc` = `GET /v1/search?type=track&q=isrc:<ISRC>`; `search` = `q=track:"t" artist:"a"`, top 10.

## Acceptance

- [ ] Fixture tests for each capability, including pagination, 401 → `ServiceUnauthorized`, 429 → limiter retry.
- [ ] Removed: client-side Spotify calls in `src/client/spotify.ts` (the file is deleted or reduced to shared types) and `src/server/spotify.ts` (folded into this service).
