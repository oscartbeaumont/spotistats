# T06 UserStore Durable Object

**Phase:** 1 · **Depends on:** T01 · **Read:** ARCHITECTURE §4 (all of it)

## Goal

Each account's history lives in its own SQLite Durable Object, with ingest and dedupe that are correct and fast.

## Files

- `src/server/userStore/UserStore.ts`: Durable Object class; runs migrations in `blockConcurrencyWhile`; exposes the RPC methods
- `src/server/userStore/schema.ts`: versioned migrations (v1 = the ARCHITECTURE §4 DDL)
- `src/server/userStore/sql.ts`: minimal `Sql` interface + adapter over `ctx.storage.sql` + test adapter over `node:sqlite`
- `src/server/userStore/ingest.ts`: track resolution, timestamp normalisation, dedupe
- `src/server/userStore/delete.ts`: `deleteSource` (with re-promotion), `deleteAll`
- `src/server/userStore/client.ts`: `UserStores` Effect service: `forAccount(accountId)` returns the RPC stub
- `src/server/userStore/*.test.ts`

## Steps

1. Implement the schema and migration runner (`meta.schema_version`).
2. `ingest(batch)` takes `{ source, plays: HistoryPlay[] }` (types from T10; if T10 isn't merged, define them in `src/server/services/model.ts` per ARCHITECTURE §6.1 and coordinate). Wrap each batch in one transaction. Resolve tracks in the order `track_sources` → `isrc` → `norm_key`. Use the `normalise` function from `src/lib/matching.ts`; if T19 hasn't landed, add the minimal `normalise` here, then move it and keep tests.
3. Dedupe exactly as ARCHITECTURE §4 describes, including the approx/exact promotion and same-source exemption.
4. `deleteSource(source)`: in one transaction, find plays where `duplicate_of` points at that source's rows, promote the earliest such duplicate per canonical play, then delete the source rows, then delete orphaned tracks.
5. `exportPlays`, `counts`, `recent`, `setTimezone`.
6. Performance target: ingesting 5,000 plays in one call takes under 2s locally.

## Acceptance

- [ ] Tests: dedupe across sources (Spotify end-time vs Last.fm start-time within the window → one play); the same source twice → two plays; approx then exact → exact canonical; deleteSource re-promotes; idempotent re-ingest (same `source_play_id`) inserts nothing.
- [ ] A benchmark test (skipped in CI with `it.skipIf(process.env.CI)`) that ingests 70k plays and reports the time.
