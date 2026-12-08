# T16 YouTube Music service

**Phase:** 2 · **Depends on:** T08, T11 · **Read:** ARCHITECTURE §6, §6.4, issue #120

## Files

- `src/server/services/youtube/index.ts`, `schemas.ts`, tests

## Capabilities

- **auth:** Google OAuth with `access_type=offline`, `prompt=consent` on first grant, PKCE; read scopes `openid email profile https://www.googleapis.com/auth/youtube.readonly`; write scope `https://www.googleapis.com/auth/youtube`. Identity = OIDC `sub`. Refresh tokens are stored encrypted.
- **history:** none from the API (Takeout import is T18).
- **libraryRead:** `playlists.list?mine=true`, `playlistItems.list` (50 per page, cost 1), liked = playlist `LL`, followed artists = `subscriptions.list?mine=true` filtered to channels ending " - Topic" or flagged as music where possible. Saved albums: not supported.
- **libraryWrite:** `playlists.insert` (50 units), `playlistItems.insert` (50 units each, sequential to keep order), `videos.rate?rating=like` (50), `subscriptions.insert` (50).
- **catalog:** `search.list?type=video&videoCategoryId=10&q=<artist title>` (100 units), then `videos.list?part=contentDetails` (1 unit) for durations. No ISRC.
- Every call passes its unit cost to the limiter (T08). `ServiceQuotaExhausted` must propagate to the workflow (T20 sleeps until the reset).
- Keep YouTube metadata only inside job items and the match cache (IDs + confidence). Respect the 30-day data rule from #120: match cache rows for `youtube-music` expire after 30 days.

## Acceptance

- [ ] Fixture tests, including quota exhaustion and resumption.
