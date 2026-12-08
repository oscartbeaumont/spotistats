# T09 Jobs API and JobHub live progress

**Phase:** 1 · **Depends on:** T01, T03 · **Read:** ARCHITECTURE §8

## Files

- `src/server/jobs/JobHub.ts`: Durable Object with hibernating WebSockets (`ctx.acceptWebSocket`); `publish(event)`, `snapshot()`
- `src/server/jobs/jobs.ts`: `Jobs` service: `create(kind, params)` (enforces 2 active per account → declared `TooManyActiveJobs`), `get`, `list`, `markSeen`, `cancel`
- `src/api/jobs.ts` + handlers: `GET /api/jobs`, `GET /api/jobs/:id`, `GET /api/jobs/:id/items`, `GET /api/jobs/:id/live` (WebSocket upgrade, session and ownership checked), `POST /api/jobs/:id/cancel`
- `src/client/jobs.ts`: `subscribeJob(id)` → Solid store; WebSocket with polling fallback every 2s; reconnect with backoff
- tests

## Steps

1. Event types exactly as ARCHITECTURE §8, as an Effect Schema union shared in `src/api/jobs.ts`.
2. JobHub persists the last snapshot in its storage and writes `jobs.progress_json` (throttled to 1/s) and the status via the `Jobs` repository.
3. Per-item rows for transfers (matched tracks and candidates) are stored in the JobHub's SQLite (`job_items` table: id, item_key, status, source_json, chosen_json, candidates_json) so the review list can page through thousands of rows. `GET /api/jobs/:id/items` reads them through RPC.
4. Cancel: mark cancelled, terminate the Workflow instance (`env.<WORKFLOW>.get(id).terminate()`), publish `failed` with reason `cancelled`.

## Acceptance

- [ ] Tests: the active-job limit, ownership checks (another account's job → 404), the event schema, snapshot-after-reconnect.
- [ ] A manual check in `pnpm dev`: a dummy workflow publishing progress shows live in two tabs; closing and reopening shows the latest state.
