# Spotistats redesign and rebuild

This is the plan for rebuilding Spotistats around the 08b "Tiled" design, real accounts, five streaming services, backups and transfers, and public profiles. It is written so each task in `tasks/` can be handed to an implementation subagent on its own.

Read in this order:

1. `PLAN.md` (this file): goals, decisions, phases, task index.
2. `AGENT_GUIDE.md`: rules every implementation agent follows.
3. `ARCHITECTURE.md`: system design, data model, service abstraction, jobs, flags, API.
4. `DESIGN.md`: design system, screens, motion spec, mobile rules.
5. `MIGRATION.md`: the production cutover runbook.
6. `tasks/T-XX-*.md`: one unit of work each.

## Why

The current app was built when Spotistats was a Spotify-only toy:

- There are no accounts. The browser keeps a Spotify access token in `localStorage`, and the worker checks it against Spotify `/me` on every call.
- All history lives in Spotify-shaped D1 tables. Production has 452 users, 1.30M listens and 197k tracks, and the database is **4.98 GB of D1's 10 GB cap**. Most of that is the `raw_json` column on every listen.
- The UI is dated and cluttered, and Discover was never finished.

Adding Apple Music, YouTube Music, Last.fm and SoundCloud, backups, transfers and public profiles needs real accounts and storage that scales per user. So this is a rebuild of the foundations as well as a redesign.

## Decisions (from the planning Q&A)

| Topic | Decision |
|---|---|
| Design | 08b "Tiled" for the app and the 08b landing page (`~/design/spotistats/redesign-directions.pen`). Every remaining screen is designed in Pen before dispatch (task P0.1). |
| Accounts | Spotistats accounts with HttpOnly session cookies. Sign in with **any** linked service; the first service creates the account; more are linked from Settings. |
| Existing users | **Force one re-login.** Legacy `localStorage` sessions are cleared and a one-time notice explains why. History is re-attached by Spotify user ID. |
| Rollout | **Big-bang cutover** with a short maintenance window ("reasonably quick"). See `MIGRATION.md`. |
| Storage | **Per-user Durable Object** (SQLite) for plays and stats. D1 keeps only global data. No raw payloads are stored anywhere in the new schema. |
| Legacy data | Full D1 export zipped to `~/Desktop/spotistats-backup.zip` at the start of the window; legacy tables are dropped 14 days after cutover. |
| History across services | **Merged with dedupe.** A play reported by two sources counts once; the exact source wins over an approximate one. |
| Apple Music | Credentials available. Library backup/restore/transfer plus **approximate** history from polling, labelled as such; exact history via the Apple privacy export upload. |
| YouTube Music | Official YouTube Data API v3 for playlists/likes/subscriptions plus Google Takeout upload for history. Transfers into YouTube run against a daily quota budget. No unofficial APIs. |
| SoundCloud | Will apply for API access. Likes/playlists/follows only, no history. |
| Last.fm | Full scrobble backfill and incremental sync. Read-only library (loved tracks can be written). |
| Feature flags | Every service sits behind a **Cloudflare Flagship** flag so it can go live when its upstream work (issues #118 to #122) is done. |
| Permissions | **Incremental scopes**: sign-in asks for read scopes; write scopes are requested the first time a user restores or transfers into that service. |
| Disconnecting | Ask each time: keep history (default) or delete plays from that source. |
| Account collisions | Offer to **merge** when a user proves ownership of both accounts. |
| Transfers | **Match, review, then write.** Playlists, liked songs, saved albums and followed artists. Max **2 active jobs per user**. Live progress; closing the tab is safe. |
| Backups | **Download only.** Generated server-side, kept in R2 for 24 hours for download, then deleted. Restore by uploading the archive. |
| File imports | Spotify extended streaming history, Apple Music Play Activity CSV, YouTube Takeout watch history, Spotistats archive and generic CSV/JSON. |
| Public profiles | Opt-in and private by default, at `/@username`. Live stats: high-level totals, top artists and top tracks; never timestamps, recent plays or now playing. |
| Usernames | 3 to 20 chars, `a-z 0-9 _ .`; reserved and impersonation names blocked; renames redirect for 30 days; names freed 30 days after account deletion. |
| Share cards | One 1200x630 template: a site-wide default plus one per `/@username`, served with CDN cache headers and a version query string. |
| Discover | **Removed** entirely. |
| Logo | **"Stats, then play" (option H)**: coral and butter bars leading into a cobalt play triangle on a paper tile. Assets in `design/logo/`, rules in DESIGN.md → Logo. The Spotify-derived logo, favicon and OG image are removed. |
| Motion | CSS first; the View Transitions API for page changes; Motion (motion.dev) only where CSS can't do it. |
| Costs | Workers Paid with Durable Objects, Workflows, R2 and WASM OG rendering is fine. |

## Upstream work owned by Oscar

| Issue | Service | Flagship flag |
|---|---|---|
| #118 | Spotify: redirect URI, extended quota, new scopes, terms | `service-spotify` (on) |
| #119 | Apple Music: MusicKit key, Sign in with Apple | `service-apple-music` |
| #120 | YouTube: Google OAuth verification, quota increase | `service-youtube-music` |
| #121 | Last.fm: API account, rate limits | `service-lastfm` |
| #122 | SoundCloud: API access approval | `service-soundcloud` |

The code for every service ships at cutover with its flag off (except Spotify). Turning a flag on is the launch.

## Phases

```
Phase 0  Prep (Oscar + Claude, before any dispatch)
  P0.1 designs + logo   P0.2 upstream issues   P0.3 Flagship   P0.4 Cloudflare resources
Phase 1  Foundations
  T01 config ─┬─ T02 flags ─────────────┐
              ├─ T03 D1 schema ─ T05 sessions
  T04 crypto ─┘                          │
              ├─ T06 UserStore ─ T07 stats port
              ├─ T08 limiter
              └─ T09 jobs + JobHub
Phase 2  Services
  T10 abstraction ─ T11 OAuth ─┬─ T12 Spotify ─ T13 sync engine
                               ├─ T14 Last.fm   ├─ T15 Apple Music
                               ├─ T16 YouTube   └─ T17 SoundCloud
  T18 file imports
Phase 3  Library and sharing
  T19 matching ─ T20 transfers ─ T21 backups/restore
  T22 account merge   T23 profiles/usernames ─ T24 OG images
Phase 4  Frontend
  T25 design system ─ T26 app shell ─┬─ T27 landing    T28 sign-in/connect
                                     ├─ T29 overview   T30 top music
                                     ├─ T31 library    T32 transfer UI
                                     ├─ T33 settings   T34 public profile + share
                                     └─ T35 story/legal ─ T36 motion pass
Phase 5  Migration and launch
  T37 legacy migration   T38 maintenance mode (ships early to main)
  T39 QA scenarios       T40 cutover (Oscar + Claude)   T41 contract (+14 days)
```

Phases 1 and 4 can run in parallel once T25 has started, because the frontend tasks can build against the API contract in `src/api` with stubbed data while the backend lands. Within a phase, tasks without a dependency between them can be dispatched at the same time.

## Task index

| Task | Title | Depends on | Owner |
|---|---|---|---|
| P0.1 | Design remaining screens and logo in Pen | — | Claude |
| P0.2 | Upstream service setup (#118 to #122) | — | Oscar |
| P0.3 | Create Flagship app and flags | — | Oscar |
| P0.4 | Create Cloudflare resources and secrets | — | Oscar |
| T01 | Bindings, exports and typed env | — | agent |
| T02 | Flags service and `/api/config` | T01 | agent |
| T03 | D1 global schema and repositories | T01 | agent |
| T04 | Crypto utilities | — | agent |
| T05 | Sessions and auth middleware | T03, T04 | agent |
| T06 | UserStore Durable Object | T01 | agent |
| T07 | Port stats queries to UserStore | T06 | agent |
| T08 | UpstreamLimiter Durable Object | T01 | agent |
| T09 | Jobs API and JobHub live progress | T01, T03 | agent |
| T10 | Music service abstraction | T02 | agent |
| T11 | OAuth framework and identity linking | T05, T10 | agent |
| T12 | Spotify service | T10, T11 | agent |
| T13 | Sync engine (cron + queue) | T06, T08, T12 | agent |
| T14 | Last.fm service and backfill | T08, T11, T06 | agent |
| T15 | Apple Music service | T11 | agent |
| T16 | YouTube Music service | T08, T11 | agent |
| T17 | SoundCloud service | T11 | agent |
| T18 | File history imports | T06, T09 | agent |
| T19 | Track matching engine | T10 | agent |
| T20 | Transfer workflow | T08, T09, T12, T19 | agent |
| T21 | Backups and restore | T20 | agent |
| T22 | Account merge | T06, T11 | agent |
| T23 | Profiles and usernames | T03, T07 | agent |
| T24 | OG and share card images | T23, P0.1 | agent |
| T25 | Design system, tokens and motion primitives | P0.1 | agent |
| T26 | App shell, routing, navigation transitions | T02, T05, T25 | agent |
| T27 | Landing page | T25, T26 | agent |
| T28 | Sign-in, connect and merge screens | T11, T26 | agent |
| T29 | Overview page | T07, T12, T26 | agent |
| T30 | Top music page | T07, T12, T26 | agent |
| T31 | Library hub (backups, restore, imports, export) | T18, T21, T26 | agent |
| T32 | Transfer wizard and job page | T20, T26 | agent |
| T33 | Settings (profile, connections, data) | T11, T23, T26 | agent |
| T34 | Public profile page and sharing | T23, T24, T26 | agent |
| T35 | Story, legal pages, 404 | T26 | agent |
| T36 | Motion and polish pass | T27 to T35 | agent + Claude review |
| T37 | Legacy data migration workflow | T03, T04, T06 | agent |
| T38 | Maintenance mode and announcement | — | agent (ships to `main` first) |
| T39 | QA scenarios (desktop, mobile, reduced motion) | Phase 4 | agent |
| T40 | Production cutover | everything | Oscar + Claude |
| T41 | Contract: drop legacy tables and code | T40 + 14 days | agent |

## How work flows

- Each task runs on its own branch, `redesign/t-xx-slug`, cut from the long-lived `redesign` branch, and merges back with a PR into `redesign`.
- Claude reviews every PR against the task's acceptance criteria before merge. DeepSeek V4.1 Flash is fast and cheap but needs a reviewer.
- Nothing merges to `main` except T38 (maintenance mode) until the cutover in T40, when `redesign` merges to `main` and deploys.
- If a task needs a decision the docs don't cover, the agent stops and reports. It does not invent product behaviour.

## Out of scope

- Dark mode (the 08b palette is light; revisit after launch).
- Native apps. The web app must work well when added to the home screen, nothing more.
- Social features beyond public profiles (no following, comments or feeds).
- Any unofficial or private service API.