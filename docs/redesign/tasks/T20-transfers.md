# T20 Transfer workflow

**Phase:** 3 · **Depends on:** T08, T09, T12, T19 (other services plug in as they land) · **Read:** ARCHITECTURE §7.2, §8

## Goal

Move playlists, liked songs, saved albums and followed artists between services on the server, with live progress, a review step for uncertain matches, and safe resumption.

## Files

- `src/api/transfers.ts`: `TransferParams` schema (source `{ type: 'service', service } | { type: 'archive', uploadId }`, target service, items `{ playlists: string[] | 'all', likedTracks, savedAlbums, followedArtists }`, `autoAccept: boolean`, `playlistPrefix?`), review decision schema
- `src/server/workflows/TransferWorkflow.ts`
- handlers: `POST /api/transfers` (validates capabilities and write scopes: missing scopes → declared `ServiceScopeMissing { scopes }` so the UI can run the incremental consent first), `POST /api/jobs/:id/review`, `GET /api/catalog/search`
- `GET /api/transfers/sources?service=` (lists playlists etc. for the wizard)
- tests with two fake services

## Steps

1. Gate the API on `feature-transfers` and both services' flags.
2. Implement the steps in ARCHITECTURE §7.2 with exactly those step names, so retries hit the Workflow step cache.
3. Store every item and its candidates in JobHub `job_items` (T09). Publish `progress` per match step and `item` events for the live list (throttled to 20/s).
4. Review: `waitForEvent('review-submitted')`. The review endpoint validates that every `review` and `missing` item has a decision (`{ choose: candidateId } | { manual: TrackRef } | { skip: true }`).
5. Writes: playlists keep order; Apple can't remove tracks, so never write duplicates (dedupe the target list first). When the source playlist isn't owned by the user, name the copy the same and set the description "Copied by Spotistats from <service>".
6. Quota: on `ServiceQuotaExhausted`, publish `quota_wait` and `step.sleep` until `resetsAtMs`.
7. Result: per target item `{ name, url, added, skipped, failed: [{ track, reason }] }`; also a CSV report in R2 (`backups/<accountId>/<jobId>-report.csv`, 1-day lifecycle), downloadable.
8. "Retry failed" in the results starts a new transfer limited to the failed tracks.

## Acceptance

- [ ] Fake-service tests: the happy path; review required; auto-accept; cancel mid-write; a crash after batch 3 → resume doesn't duplicate; YouTube-like quota pause → resume after reset; unsupported item rejected.
