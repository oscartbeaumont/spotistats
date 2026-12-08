# T14 Last.fm service and backfill

**Phase:** 2 · **Depends on:** T06, T08, T11 · **Read:** ARCHITECTURE §6, §7.4, issue #121

## Files

- `src/server/services/lastfm/index.ts`, `schemas.ts`, tests
- `src/server/workflows/HistoryImportWorkflow.ts`: Last.fm backfill
- `POST /api/imports/lastfm/backfill` handler

## Capabilities

- **auth:** web auth: redirect to `https://www.last.fm/api/auth/?api_key=…&cb=<callback>`; callback receives `token`; `auth.getSession` (signed with `api_sig` = md5 of sorted params + secret) → session key, stored in `refresh_token_enc`; identity = username.
- **history:** `user.getRecentTracks&from=<cursor>&limit=200&extended=1`. Skip the `nowplaying` entry. `sourcePlayId = <uts>:<mbid or norm key>`, precision `exact`.
- **backfill:** walk pages from the last page backwards (oldest first) using `totalPages`; one Workflow step per page; publish progress to JobHub; hand over the cursor at the end.
- **nowPlaying:** the `@attr.nowplaying` entry of `getRecentTracks&limit=1`.
- **top:** `user.getTopTracks|getTopArtists|getTopAlbums&period=7day|1month|6month|12month|overall`.
- **libraryRead:** loved tracks (`user.getLovedTracks`) as "liked". No playlists.
- **libraryWrite:** `track.love` only.
- No catalog (Last.fm isn't a transfer target except "liked").
- Send a descriptive `User-Agent: Spotistats/1.0 (+https://spotistats.otbeaumont.me)`.

## Acceptance

- [ ] Fixture tests including signature generation, pagination, nowplaying skipping, and the 29 (rate limit) error code → `ServiceRateLimited`.
- [ ] Backfill resumes correctly after a simulated failure mid-way (Workflow step caching).
