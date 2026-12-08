# T05 Sessions and auth middleware

**Phase:** 1 · **Depends on:** T03, T04 · **Read:** ARCHITECTURE §5

## Files

- `src/server/session.ts`: `Session` service (`create(accountId, userAgent)`, `resolve(request)`, `destroy`), cookie helpers
- `src/server/api.ts`: replace `withUser`/`withTracking` with `withAccount` (keep the old helpers until the legacy endpoints are deleted in T26)
- `src/api/index.ts`: `SessionGroup` (`GET /api/session`, `POST /api/session/logout`)
- `src/server/middleware.ts`: Origin check for mutating `/api/*` requests
- tests

## Steps

1. Implement the cookie exactly as in ARCHITECTURE §5 (only the hash is stored; rolling expiry updated at most hourly).
2. `withAccount` yields `{ account, sessionId }` or a declared 401.
3. `GET /api/session` returns the account, identities without token fields, and the flag snapshot.
4. Logout deletes the session row and clears the cookie.
5. Origin check: `POST`/`PUT`/`PATCH`/`DELETE` under `/api/` with an `Origin` that isn't `PUBLIC_ORIGIN` (or `http://localhost:5173`/`127.0.0.1:5173` in dev) get 403. OAuth callbacks are exempt (Apple posts cross-site).

## Acceptance

- [ ] Tests: create/resolve/expire/rolling update/logout; Origin check allow/deny; no token fields leak from `/api/session`.
