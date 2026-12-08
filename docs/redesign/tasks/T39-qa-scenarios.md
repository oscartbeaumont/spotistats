# T39 QA scenarios

**Phase:** 5 · **Depends on:** all of Phase 4

## Work

1. Rewrite `.cdp/fixtures.ts` for the new API (session cookie stub, `/api/config`, `/api/stats/*`, jobs, WebSocket stub or polling fallback).
2. One scenario per page and flow: landing, sign-in (+ errors, relogin notice), overview (all states), top music, library (backup, import, restore), transfer (wizard, progress, review, results, quota wait, reload mid-job), settings (profile, connections, disconnect both ways, delete account), public profile (public, private 404, redirect), story, legal, 404, merge.
3. Every scenario runs at 1440x900 and 390x844 (`--width`/`--height`), and the responsive scenario also runs at 200% text and with reduced motion (`page.emulateMedia({ reducedMotion: 'reduce' })`).
4. Keep `assertNoHorizontalOverflow` on every page.
5. Delete scenarios for removed features (discover).

## Acceptance

- [ ] All scenarios pass against `pnpm dev`; reports attached to the PR.
