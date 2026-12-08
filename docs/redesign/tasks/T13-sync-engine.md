# T13 Sync engine

**Phase:** 2 · **Depends on:** T06, T08, T12 · **Read:** ARCHITECTURE §2, §3 (identities), §6.3; existing `src/server/worker.ts`, `src/server/tracking.ts`

## Goal

Keep every connected history source up to date, the same way today's Spotify sync works, but for any service.

## Files

- `src/server/sync/scheduler.ts`: cron: select due identities (`history_sync = 'on'`, `next_sync_after <= now`, service enabled), enqueue `{ identityId }` in batches of 100
- `src/server/sync/consumer.ts`: queue consumer: load identity, call `service.history.fetchSince`, `UserStore.ingest`, update cursor/`last_sync_at`/`next_sync_after`; map errors (permanent → `reauth_required`, rate limit → retry later)
- `src/server/sync/policy.ts`: intervals (Spotify 15 min, Apple 15 min, Last.fm 15 min) and the **6-month auto-pause** (`accounts.last_seen_at` older than 183 days → `history_sync = 'paused'`; resumes on the next visit)
- `src/server/worker.ts`: rewire `scheduled` and `queue` to these; keep its tested error-classification ideas (`permanent`, no disable on 400)
- daily cron: tokens expiring in 7 days (Apple Music User Tokens) → flag for re-auth in the UI; release held usernames (T23 owns that logic and exposes it); delete finished jobs older than 90 days
- `POST /api/connections/:id/sync` (manual "Refresh", rate-limited to once per minute)
- tests

## Acceptance

- [ ] Tests port the scenarios from `src/server/tracking.test.ts` and `worker` tests to the new engine.
- [ ] A disabled service's identities are skipped and not modified.
