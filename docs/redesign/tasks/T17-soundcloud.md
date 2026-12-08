# T17 SoundCloud service

**Phase:** 2 · **Depends on:** T11 · **Read:** ARCHITECTURE §6, issue #122

## Files

- `src/server/services/soundcloud/index.ts`, `schemas.ts`, tests

## Capabilities

- **auth:** OAuth 2.1 authorization code + PKCE (`https://secure.soundcloud.com/authorize`, token `https://secure.soundcloud.com/oauth/token`), refresh tokens; identity from `GET /me` (urn).
- **history / top / nowPlaying:** none.
- **libraryRead:** `/me/playlists`, playlist tracks, `/me/likes/tracks`, `/me/likes/playlists` (albums are playlists with `playlist_type = album`), `/me/followings`.
- **libraryWrite:** create a playlist with tracks (`POST /playlists`), replace tracks (`PUT /playlists/{urn}` with the full ordered list, chunked if large), like (`POST /likes/tracks/{urn}`), like playlist/album, follow (`PUT /me/followings/{urn}`).
- **catalog:** `GET /tracks?q=` (use `publisher_metadata.isrc` when present).
- Verify every endpoint against the current SoundCloud API docs before implementing; SoundCloud moved to URN identifiers. If an endpoint differs, follow the docs and note it in the PR.

## Acceptance

- [ ] Fixture tests for each capability.
