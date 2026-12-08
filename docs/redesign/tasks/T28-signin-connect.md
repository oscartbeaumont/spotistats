# T28 Sign-in, connect and merge screens

**Phase:** 4 · **Depends on:** T11, T26 · **Reference:** `design/signin-*.png`, `merge-*.png`

## Files

- `src/pages/SignIn.tsx` (replaces `Login.tsx`): one button per enabled service (`/api/auth/:service/start?intent=signin&tz=<browser tz>`), the error messages mapped from `?error=` codes (keep today's helpful wording from `src/lib/authorization.ts`), the relogin notice
- `src/components/AppleConnect.tsx`: the two-step Apple flow (Sign in with Apple, then MusicKit authorise) with clear copy about needing an Apple Music subscription for library access
- `src/pages/MergeAccounts.tsx`: `/settings/connections/merge?offer=…`: shows both accounts' summaries (display name, services, play counts) and "Merge into this account" / "Cancel"; then a live job page
- `src/client/scopes.ts`: `ensureWriteScopes(service, returnTo)`, which checks `identity.scopes` and redirects through `intent=scopes&access=write` if needed

## Acceptance

- [ ] A cdp scenario with stubbed OAuth covers: sign in, error codes, relogin notice, merge offer, cancel.
