# Production cutover runbook

**Owner:** Oscar, with Claude on hand. Implementation agents never run any step in this file.

**Goal:** move 452 legacy users (1.30M plays, 197k tracks, 4.98 GB) from the Spotify-shaped D1 tables into accounts plus per-user `UserStore` Durable Objects, keep a full backup, and switch to the rebuilt app in one window.

**Expected window:** 45 to 75 minutes. Most of it is the D1 export.

## What moves where

| Legacy (D1) | New |
|---|---|
| `spotify_tracking_users` row | `accounts` row (display name, created_at = legacy created_at, last_seen_at = legacy last_read_at) + `identities` row (service `spotify`, `history_sync` = `on` if `enabled = 1`, else `off`; `history_consented_at` = `consented_at`) + private `profiles` row |
| `spotify_tokens.refresh_token`, `scope` | `identities.refresh_token_enc` (AES-GCM), `identities.scopes` |
| `spotify_sync_state` | `identities.sync_cursor` (= `last_played_at_ms`), `last_sync_at`, `last_error`, `next_sync_after` |
| `spotify_listens` + `spotify_tracks` | `UserStore.plays` + `tracks` + `track_sources` + `track_artists`, with source `spotify`, precision `exact`, `source_play_id` = legacy `id`, and `played_at_ms` normalised to start time where the duration is known |
| `raw_json` (both tables) | **Not migrated.** Kept only in the backup zip, and in the legacy tables until T41. |

Disabled users (139) keep their history. Nothing in the legacy data is deleted during the window.

## Before the day

1. **Merge-ready:** every task through T39 is merged to `redesign`, CI is green, and Claude has reviewed T37.
2. **Rehearsal:** T37 ships `scripts/legacy-fixture.ts`, which generates a local D1 shaped like production: 450 users, 1.3M listens, one user with 70k. Run the full migration locally with `pnpm dev` and the admin endpoint. Record the duration and the verification report. Go only if verification is 100% and the run takes under 30 minutes locally.
3. **Secrets and resources** (P0.4) exist in production: `TOKEN_ENCRYPTION_KEY`, `ADMIN_TOKEN`, the R2 bucket with lifecycle rules, the Flagship app and flags (`service-spotify` on, everything else off), Durable Object and Workflow exports.
4. **Spotify app:** the new redirect URI from #118 is added. Keep the old one too.
5. **Announce:** T38's banner has been live on `main` for at least 3 days ("Spotistats is being rebuilt on <date>, <time> UTC. It'll be offline for about an hour, and you'll need to sign in again afterwards. Your history is safe.").
6. **Disk space:** at least 20 GB free on the Mac doing the export (the SQL dump is larger than the database).

## Cutover

| # | Step | Command / action | Check |
|---|---|---|---|
| 1 | Maintenance on (old code) | Set the `MAINTENANCE_MODE` var to `on` and redeploy the **current** `main` (T38 is already live there) | Site shows the maintenance page; `/api/*` returns 503; cron and queue no-op |
| 2 | Let in-flight queue messages drain | wait 2 minutes; watch Worker logs | No sync activity |
| 3 | Time Travel bookmark | `npx wrangler d1 time-travel info spotistats` | Save the bookmark in the cutover notes |
| 4 | Full export | `npx wrangler d1 export spotistats --remote --output ~/Desktop/spotistats-backup.sql` (blocks the DB while it runs, which is fine in maintenance) | The command finishes without error |
| 5 | Zip and verify | `cd ~/Desktop && zip -9 spotistats-backup.zip spotistats-backup.sql && unzip -t spotistats-backup.zip` | Zip test OK |
| 6 | Verify the backup | `sqlite3 /tmp/verify.db < ~/Desktop/spotistats-backup.sql` then `select count(*) from spotify_listens; select count(*) from spotify_tracking_users;` | 1,300,937+ listens and 452+ users (production counts at that moment, taken in step 3's notes with the same query) |
| 7 | Remove the unzipped SQL | `rm ~/Desktop/spotistats-backup.sql /tmp/verify.db` | Only the zip remains. It holds personal data: keep it encrypted (FileVault) and never upload it. |
| 8 | Apply new D1 migrations | `pnpm db:migrate:remote` (0003 and later; legacy tables untouched) | `d1_migrations` lists them |
| 9 | Deploy the rebuild with maintenance still on | merge `redesign` → `main`, `MAINTENANCE_MODE=on`, `pnpm ship` | Maintenance page still showing; `/api/admin/*` reachable with the token |
| 10 | Run the migration | `curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://spotistats.otbeaumont.me/api/admin/migrations/legacy` → `{ id }` | |
| 11 | Watch progress | `GET /api/admin/migrations/legacy/:id` every minute | Users done / total, plays copied / expected, failures list |
| 12 | Verify | The workflow's final report: per user, legacy listen count == UserStore canonical plays + legacy-internal duplicates; total listening ms within 0.1%; 5 random users' insights match the legacy endpoint | 100% pass. Any failure: fix and re-run that user only (`POST …/legacy?user=<id>`; the per-user workflow is idempotent through `source_play_id`) |
| 13 | Smoke test as yourself | Temporary allow-list: `MAINTENANCE_MODE=allow:<your ip>`; sign in with Spotify; check overview numbers against the legacy numbers from step 12 | Stats match; sync runs once; Now playing works |
| 14 | Maintenance off | `MAINTENANCE_MODE=off` | Site live |
| 15 | Watch for an hour | Worker logs, error rate, queue backlog, sign-in success | No spike in 5xx; syncs succeeding |

Sync is paused for the length of the window. Spotify only returns the last 50 plays, so anyone who plays more than about 50 tracks during the window loses the oldest of them. At about an hour that's very unlikely; it's in the announcement as a known risk.

## Rollback

| When | How |
|---|---|
| Before step 9 | Turn maintenance off on the old deployment. Nothing has changed. |
| Steps 9 to 13 | Roll back to the previous Worker version (`cf` rollback or redeploy the previous `main` commit), then maintenance off. The new tables and Durable Objects are ignored by the old code. |
| After step 14, within 14 days | Redeploy the old version. The legacy tables are intact, but plays recorded after the cutover exist only in Durable Objects; they can be exported from the admin endpoint and re-inserted. Users would need to sign in again with the old flow. |
| Disaster | `npx wrangler d1 time-travel restore spotistats --bookmark=<step 3>`, or restore from the backup zip into a new D1 database and repoint the binding. |

## After (T41, 14 days later)

1. Confirm no rollback is needed, and that every account's `meta.legacy_migrated_at` is set.
2. Ship migration `00xx_drop_legacy.sql`: drop `spotify_listens`, `spotify_tracks`, `spotify_sync_state`, `spotify_tokens`, `spotify_tracking_users`.
3. Remove the legacy code paths and the admin migration endpoints, and delete `ADMIN_TOKEN`.
4. Check the D1 size in the dashboard. Expect it to fall from about 5 GB to a few MB. (If storage isn't reclaimed, open a Cloudflare support ticket; D1 manages compaction itself.)
5. Keep `~/Desktop/spotistats-backup.zip` for 90 days after cutover, then delete it securely. Note the deletion date in the cutover notes.