# T26 App shell, routing and navigation transitions

**Phase:** 4 · **Depends on:** T02, T05, T25 · **Read:** ARCHITECTURE §5, §13; DESIGN.md (Grid, Motion)

## Files

- `src/layout/AppShell.tsx`: desktop top bar (wordmark, rendered with `LogoLockup` from T25: glyph on a white tile + live-text wordmark; tabs Overview / Top music / Library, ⌘K placeholder button for later, Sources chip, avatar menu: Settings, Your profile, Sign out); mobile top bar + bottom tab bar (Overview, Top, Library, Settings) + mini Now playing bar
- `src/layout/PublicLayout.tsx`: for the landing, legal and public profile pages
- `src/router.tsx`, `src/lib/routes.ts`: the new route table and the 301 redirects from ARCHITECTURE §13 (server-side redirects in the middleware so SEO keeps them)
- `src/client/session.ts`: SSR-aware session (from `/api/session` and the server-rendered state); legacy `localStorage['auth']` cleanup + relogin notice flag
- `src/client/api.ts`: an Effect `HttpApiClient` for the new contract (replace today's client)
- view transitions: wrap router navigation in `runViewTransition` (`src/lib/viewTransition.ts`), with `view-transition-name: app-chrome` on the bars and `nav-pill` on the active tab
- **delete Discover:** `src/pages/Discover.tsx`, `src/client/discovery*`, `src/lib/discovery*`, `src/server/discovery*`, the discovery API endpoints, Discover references in `RootLayout`, `Account`, `Privacy`, `features.ts`, the analytics events and the `.cdp/qa-discover.ts` scenario
- keep the PostHog analytics working (`src/client/analytics.ts`); rename page events to the new routes

## Acceptance

- [ ] Signed-out `/` server-renders the landing page; signed-in `/` server-renders the overview shell (no flash of the wrong page).
- [ ] The old URLs 301 to the new ones (test in `src/server/middleware.test.ts`).
- [ ] Page changes animate per DESIGN.md and don't animate with reduced motion.
- [ ] `grep -ri discover src` returns nothing except unrelated words.
- [ ] A cdp scenario covers navigation on desktop and mobile.
