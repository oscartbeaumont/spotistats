# T03 D1 global schema and repositories

**Phase:** 1 · **Depends on:** T01 · **Read:** ARCHITECTURE §3

## Files

- `migrations/0003_accounts.sql` (exact DDL from ARCHITECTURE §3)
- `src/server/db/accounts.ts`, `identities.ts`, `sessions.ts`, `oauthStates.ts`, `usernames.ts`, `profiles.ts`, `jobs.ts`, `matchCache.ts`: one Effect service each
- `src/server/db/*.test.ts` using `src/server/sqliteD1.ts`

## Steps

1. Write the migration. Don't modify or drop any `spotify_*` table.
2. For each table, write a repository with the queries the architecture needs (create, get, update, list by account, due identities ordered by `next_sync_after`, active job count by account, and so on). Columns ending `_enc` are opaque strings here; encryption is T04 and T05's concern.
3. IDs are ULIDs (from T04; if T04 isn't merged yet, import from `src/lib/ulid.ts` and coordinate).
4. Times are epoch milliseconds everywhere.

## Acceptance

- [ ] `pnpm db:migrate:local` applies cleanly on top of 0001 and 0002.
- [ ] Repository tests cover every query, including the uniqueness of `(service, external_user_id)` and the active-jobs count.
