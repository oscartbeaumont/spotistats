# T38 Maintenance mode and announcement

**Phase:** 5 · **Depends on:** none · **Branch:** cut from `main`, merged to `main` (this ships **before** the rebuild)

## Files

- `src/server/middleware.ts`: when `MAINTENANCE_MODE` is `on`, return 503 with a small static HTML page (no app JS) for every non-asset request, `Retry-After: 3600`; `/api/*` returns 503 JSON. `allow:<ip>[,<ip>]` lets those IPs through (`CF-Connecting-IP`).
- `src/server/worker.ts`: `scheduled` and `queue` return immediately when maintenance is on (queue messages are retried later).
- an announcement banner component on the current UI, driven by a text var `ANNOUNCEMENT` (empty → hidden), dismissible per browser
- `cloudflare.config.ts`: the `MAINTENANCE_MODE` and `ANNOUNCEMENT` vars

## Acceptance

- [ ] Tests for on/off/allow-list in `middleware.test.ts` and for the worker no-op.
- [ ] Works on the current (pre-rebuild) code, because it ships first.
