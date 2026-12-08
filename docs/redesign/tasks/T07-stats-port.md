# T07 Port stats queries to UserStore

**Phase:** 1 · **Depends on:** T06 · **Read:** ARCHITECTURE §4 (Stats queries), existing `src/server/insights.ts`, `src/server/tracking.ts`, `src/lib/weeks.ts`, `src/lib/insights.ts`

## Goal

Same numbers as today, from the new schema, with timezone support and service-agnostic top lists.

## Files

- `src/server/userStore/stats.ts`: `insights`, `weeklyHistory`, `weeklyInsights`, `top`, `publicSummary`
- `src/server/userStore/stats.test.ts`: port **every** case from `src/server/insights.test.ts` and the weekly tests in `src/server/tracking.test.ts`, adapted to the new schema
- `src/api/index.ts`: `StatsGroup` (`/api/stats/*` per ARCHITECTURE §12)
- handlers in `src/server/handlers/stats.ts`

## Steps

1. Copy the SQL and adapt the table and column names: `spotify_listens` → `plays` (add `duplicate_of is null`), `spotify_tracks` → `tracks` (+ `track_artists` for artist counts, matching today's "including features" rule).
2. Add the `tz` parameter: compute local hour and weekday with the account's IANA timezone. SQLite can't do IANA zones, so fetch the minimal columns (`played_at_ms`) for the hour and weekday aggregations and bucket them in TypeScript with `Intl.DateTimeFormat`. Test DST boundaries for `Europe/London` and `America/New_York`.
3. `top({ kind, range })` for tracks, artists and albums from history.
4. `publicSummary(period)` returns only the fields in ARCHITECTURE §11.
5. The response shapes for `/api/stats/insights` and the weekly endpoints match today's `/api/account/stats/*` responses, so the frontend port is mechanical.

## Acceptance

- [ ] All ported tests pass with identical expected values (except where a timezone is now applied; those tests are duplicated with `UTC` and a non-UTC zone).
