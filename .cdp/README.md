# QA scenarios

One cdp-report scenario per page and flow, all driving the real Worker through
the development-only sign-in. Each file's default export lists the states worth
screenshotting, at both widths.

The fixtures in [`fixtures.ts`](./fixtures.ts) cover the new API surface:

- **Session** — `signIn` creates a throwaway account through
  `POST /__dev/session` (the real cookie and the real SSR shell), optionally
  linking tokenless connections or seeding a public profile. `signOut` drops
  the cookie.
- **`/api/config`** — `installConfig` serves the documented flags with the
  services and features a scenario changes; the defaults are Spotify on, file
  imports on, everything else off.
- **`/api/stats/*`** — `installStats` serves insights, weekly pages, top and
  recent reads; a path without a stub falls through to the Worker.
- **`/api/jobs` and the JobHub** — `installJobs` serves the list, detail, items,
  review, cancel and seen routes and stands in for the live socket. Without
  `live`, the client's polling fallback reads the same records.

Pages that read their flags from the SSR session snapshot (the Library hub, the
transfer wizard) cannot be re-flagged at the network boundary, so run the suite
with the service and feature flags on:

```sh
FLAGS_OVERRIDE='{"feature-transfers":true,"feature-public-profiles":true,"service-apple-music":true,"service-youtube-music":true,"service-lastfm":true,"service-soundcloud":true}' pnpm dev -- --port 5339
```

Then run every scenario at desktop and mobile, for example:

```sh
cdp-report .cdp/qa-overview.ts --base-url http://localhost:5339 \
  --width 1440 --height 900 --out .cdp-report/overview-desktop

cdp-report .cdp/qa-overview.ts --base-url http://localhost:5339 \
  --width 390 --height 844 --out .cdp-report/overview-mobile
```

`cdp-report` is the harness in the agent tooling; its entry point is
`scripts/main.ts` and it takes the same flags when run directly.

## Coverage

| Scenario | Page or flow |
|---|---|
| `qa-signed-out` | Landing, sign-in and policies for a visitor with no session, legacy redirects, robots |
| `qa-landing` | Landing sections, service flags, the service picker, the sample account |
| `qa-sign-in` | Sign-in, OAuth errors, the relogin notice, merge preview and job |
| `qa-overview` | Overview: sample month, ranges, weeks, custom dates, empty states, failures, skeletons |
| `qa-top` | Top music: kinds, sources, paging, shortcuts, failures |
| `qa-library` | Library: backup download, CSV and archive import, restore, Last.fm backfill, jobs |
| `qa-transfer` | Transfer wizard, live progress, quota wait, reload mid-job, review, results |
| `qa-settings` | Settings: profile, username, connections, disconnect both ways, export, deletion |
| `qa-profile` | Public profile: published, hidden blocks, private 404, rename redirect, sharing |
| `qa-story` | Listening story: every slide, pause, swipe, reduced motion, custom range |
| `qa-legal` | Privacy, security, terms |
| `qa-404` | The 404 page signed in and signed out |
| `qa-announcement` | The rebuild announcement banner |
| `qa-navigation` | Shell, routing, view transitions, keyboard, sign-out failure |
| `qa-motion` | Motion catalogue, reduced motion, tablet grid, 200% text |
| `qa-design-system` | The `/__ui` gallery |
| `qa-og` | Site and profile share cards |
| `qa-responsive` | Every page at 390 with 200% text and reduced motion, and the main pages at 1440 |

Reports and screenshots are written outside the repository; do not commit them.
