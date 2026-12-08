# T10 Music service abstraction

**Phase:** 2 · **Depends on:** T02 · **Read:** ARCHITECTURE §6 (all)

## Goal

One interface every service implements, with capabilities describing what each can do, so workflows and the UI never call a missing feature.

## Files

- `src/server/services/model.ts`: `ServiceId`, `TrackRef`, `AlbumRef`, `ArtistRef`, `PlaylistRef`, `HistoryPlay`, `NowPlaying` (Effect Schema)
- `src/server/services/errors.ts`: the declared errors from ARCHITECTURE §6.2
- `src/server/services/MusicService.ts`: the interface and part interfaces (`OAuthProvider`, `HistorySource`, `HistoryBackfill`, `NowPlayingSource`, `TopSource`, `LibraryReader`, `LibraryWriter`, `Catalog`); read methods return `Stream`s of pages
- `src/server/services/capabilities.ts`: the capability type and the table from ARCHITECTURE §6.3 as data
- `src/server/services/registry.ts`: `MusicServices` Effect service: `get(id)` (fails `ServiceDisabled` when the flag is off), `enabled()`, `capabilities(id)`
- `src/server/services/http.ts`: shared `serviceFetch(service, request, { cost, priority })` = limiter (T08) + JSON decode with a schema + error mapping (401 → `ServiceUnauthorized`, 403 with a scope message → `ServiceScopeMissing`, 429 → `ServiceRateLimited`, 5xx → `ServiceUpstreamError`)
- `src/server/services/tokens.ts`: `IdentityTokens` service: get a valid access token for an identity (decrypt, refresh if expiring within 60s, persist, mark `reauth_required` on refresh rejection)
- extend `/api/config` with capabilities
- tests with a fake service

## Acceptance

- [ ] A fake service in tests implements only `libraryRead`; the registry reports the right capabilities, and `get` respects flags.
- [ ] `serviceFetch` error mapping is covered by tests.
