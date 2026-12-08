# T37 Legacy data migration workflow

**Phase:** 5 · **Depends on:** T03, T04, T06 · **Read:** MIGRATION.md (all), ARCHITECTURE §3, §4

## Goal

A resumable, verifiable job that moves every legacy user into accounts and UserStores during the cutover window, fast enough to keep the window short.

## Files

- `src/server/workflows/LegacyMigrationWorkflow.ts`: coordinator: list legacy users, start `MigrateUserWorkflow` per user with **8 running at once**, collect results, build the report
- `src/server/workflows/MigrateUserWorkflow.ts`: one user, idempotent:
  1. `step 'account'`: upsert account + Spotify identity (encrypt the refresh token) + private profile + cursor fields, per the MIGRATION.md table. If an identity for that Spotify user already exists (a re-run), reuse it.
  2. `step 'page:<n>'`: read 5,000 listens joined to tracks **without `raw_json`**, keyset-paged on `(played_at_ms, id)` for that user, and `UserStore.ingest` them (source `spotify`, `sourcePlayId` = legacy listen id, track external id = `spotify_track_id`, artists split from `artist_names` using the same rule as today's insights code).
  3. `step 'verify'`: compare the legacy count with `UserStore.counts()` (canonical + duplicates), and the legacy total listening ms with the new one. Record pass or fail.
  4. Set `meta.legacy_migrated_at`.
- `POST /api/admin/migrations/legacy` (optional `?user=<spotify id>` to re-run one) and `GET /api/admin/migrations/legacy/:id` (progress + report), both requiring `ADMIN_TOKEN`
- `scripts/legacy-fixture.ts`: generates a **local** D1 with legacy tables shaped like production (450 users, 1.3M listens, one user with 70k, realistic durations, some duplicate timestamps, null album names, multi-artist strings), for the rehearsal
- tests on a small fixture

## Notes

- Legacy listens from the same user and source never dedupe against each other (ARCHITECTURE §4), so counts must match exactly. If two legacy rows collide on `(track, played_at_ms)` they were already unique by the legacy constraint.
- Never read `raw_json`. Never write to legacy tables.
- Log progress through `jobs` (kind `migrate` is admin-only, not shown in the UI).

## Acceptance

- [ ] The rehearsal on the generated fixture: 100% verification pass, total time recorded in the PR, under 30 minutes locally.
- [ ] Re-running the whole migration is a no-op (counts unchanged).
