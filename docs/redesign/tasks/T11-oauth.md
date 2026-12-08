# T11 OAuth framework and identity linking

**Phase:** 2 · **Depends on:** T05, T10 · **Read:** ARCHITECTURE §5 (OAuth), §10

## Goal

Generic `start`/`callback` routes that sign people in, create accounts, link services, add scopes and detect account collisions, with each service supplying only its provider details.

## Files

- `src/server/auth/routes.ts`: `GET /api/auth/:service/start`, `GET|POST /api/auth/:service/callback`
- `src/server/auth/outcome.ts`: the signin/link/scopes/merge-offer decision as a pure function (heavily tested)
- `src/server/auth/mergeOffer.ts`: signed 10-minute offer token (HMAC from T04)
- `src/server/middleware.ts`: route the auth paths before the SSR handler (as `oauth.ts` routes are today)
- Move the reusable parts of `src/server/oauth.ts` (state signing ideas, error-reason mapping, the iOS Safari notes) here. Delete `oauth.ts` once Spotify is on the new flow (T12).
- tests

## Steps

1. `start` validates the service flag, intent and `return` path, writes the `oauth_states` row (PKCE `S256` when `provider.supportsPkce`), and redirects.
2. `callback` follows ARCHITECTURE §5 step by step. Provider errors (user cancelled, invalid scope) redirect to `/signin?error=<reason>` using reason codes like today's `spotifyErrorReason`.
3. New accounts get `display_name` and `avatar_url` from the identity, `timezone` from a `tz` query param that the sign-in page passes through `start`, and a private `profiles` row.
4. Only `link` intent can trigger a merge offer. `signin` with an identity always signs into its own account.
5. The state row is deleted on first use; replay → `/signin?error=expired`.

## Acceptance

- [ ] Outcome tests for every row of the ARCHITECTURE §5 table.
- [ ] Integration test with a fake provider: signin creates account + session cookie; link attaches; scopes upgrade updates `identities.scopes`; a collision redirects to the merge page.
