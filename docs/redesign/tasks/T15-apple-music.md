# T15 Apple Music service

**Phase:** 2 · **Depends on:** T11 · **Read:** ARCHITECTURE §5 (Apple), §6, issue #119

## Files

- `src/server/services/apple/index.ts`, `developerToken.ts`, `signInWithApple.ts`, `schemas.ts`, tests
- `GET /api/apple/developer-token` (short cache, signed-in or mid sign-in only), `POST /api/connections/apple-music/music-token`
- `src/client/apple/musickit.ts`: load MusicKit JS on demand, `configure`, `authorize()`, post the token

## Capabilities

- **developer token:** ES256 JWT (`alg ES256, kid <key id>`, `iss <team id>`, `iat`, `exp` ≤ 180 days); cache in memory for 12h; regenerate when under 7 days to expiry.
- **auth (identity):** Sign in with Apple, `response_mode=form_post`, scopes `name email`; validate `id_token` against Apple's JWKS; identity = `sub`. The client secret is an ES256 JWT signed with the Sign in with Apple key.
- **music token:** stored in `refresh_token_enc`; no refresh. A 401/403 from Apple → `reauth_required` and the UI asks to reconnect.
- **history (approx):** poll `GET /v1/me/recent/played/tracks?limit=30` (paged to 50). Compare with the last-seen list stored in `sync_cursor` (JSON of ids in order) and treat new leading items as new plays. Assign `played_at_ms` by walking back from the poll time by each track's duration. Precision `approx`; `sourcePlayId = apple:<songId>:<poll time>:<position>`. Document clearly in code that these are estimates and that file imports (exact) replace them through dedupe.
- **top:** `GET /v1/me/history/heavy-rotation` as a "Heavy rotation" list.
- **libraryRead:** library playlists, playlist tracks, library songs (as liked: `ratings` where `value = 1`, plus library songs as an option), library albums. Followed artists: not supported.
- **libraryWrite:** `POST /v1/me/library/playlists` (with tracks), `POST /v1/me/library/playlists/{id}/tracks` (100 per call), `PUT /v1/me/ratings/songs/{id}` (love), `POST /v1/me/library?ids[albums]=`.
- **catalog:** storefront from `GET /v1/me/storefront`; `byIsrc` = `GET /v1/catalog/{sf}/songs?filter[isrc]=`; `search` = `GET /v1/catalog/{sf}/search?types=songs&term=`.

## Acceptance

- [ ] Fixture tests for each capability; the approx history diff (new items, no change, a list longer than the overlap) is unit tested.
- [ ] Flag off by default; every route returns 404 when it's off.
