# T23 Profiles and usernames

**Phase:** 3 · **Depends on:** T03, T07 · **Read:** ARCHITECTURE §11

## Files

- `src/lib/usernames.ts`: `validateUsername(name)` → `ok | { reason: 'length'|'characters'|'reserved'|'impersonation'|'profanity'|'pattern' }`
- `src/lib/reservedUsernames.ts`: the reserved list (every route segment from `src/lib/routes.ts`, plus: admin, administrator, root, system, staff, support, help, helpdesk, security, abuse, postmaster, webmaster, mod, moderator, official, verified, team, billing, payments, api, app, www, mail, email, status, blog, docs, about, privacy, terms, settings, account, signin, signup, login, logout, register, me, you, user, users, u, null, undefined, spotistats, spotify, apple, applemusic, youtube, youtubemusic, google, lastfm, soundcloud, tidal, deezer, oscar, oscartbeaumont). Keep it alphabetical; tests assert it's sorted and lowercase.
- `obscenity` dependency for profanity
- `src/server/profiles.ts`: `Profiles` service: get/update settings, `claimUsername` (transaction: check availability across `active|redirect|held` with `hold_until > now`, rename cooldown of 7 days, old name → `redirect` for 30 days), `releaseExpired` (daily cron), `resolvePublic(name)` → profile | redirect | not found
- API: `GET/PUT /api/profile`, `POST /api/profile/username`, `GET /api/usernames/:name/available` (rate-limited)
- `GET /@:username` data loader for SSR (T34 renders it); caching headers per ARCHITECTURE §11
- `summary_version` maintenance
- tests

## Acceptance

- [ ] Tests for every validation reason, case-insensitivity, the cooldown, redirects, held names after deletion, and private profiles returning 404.
