# Spotistats redesign — screen index

Every frame below lives in `~/design/spotistats/redesign-directions.pen` and is exported here at 1x (`<name>.png`) and 2x (`<name>@2x.png`).

`overview-desktop.png` and `landing-desktop.png` are the screen frames inside the two 08b boards (the boards themselves also carry a direction header and palette strip).

Source of truth: the boards **08b — Tiled, refined** (the app), **08b — Landing page** and **P0.1 — Logo, final (H)**, plus the P0.1 frames added for every other screen. Only DESIGN.md tokens, type scale and components are used; service names are text with a neutral `ServiceIcon`, never a streaming-service logo.

Desktop frames are 1440 wide, mobile frames 390, except the share menu (420), the disconnect dialog (900) and the two OG cards (1200×630). Rules of the grid: 4 columns, 16px gaps, 32px page margins (16px under 768px).

`story-mobile.png` is the exception that is a strip, not a single screen: it shows all eight story slide types side by side at 390×693.

## Screens

| PNG | Pen frame | Node id | Notes |
|---|---|---|---|
| `landing-desktop.png` | 08b — Landing page / Landing — desktop | `dOoBf` | Signed-out home at 1440. Hero mosaic is the real Tile + NowPlayingCard with fixture numbers, not images. Service pills read /api/config: enabled → Available (sign-in link), disabled → Planned. Primary CTA becomes "Get started" with a service picker when more than one service is enabled. "Explore a sample account" opens /?sample=1 with the read-only banner. Motion: hero tiles drift in staggered, bento cards fade up on scroll. |
| `landing-mobile.png` | P0.1 — Landing — mobile | `TIbub` | 390 layout of the same page: nav keeps wordmark + Get started, hero display 44, CTAs full width, mosaic is 2×2 compact tiles + now playing, services stack, features stack, ink CTA, footer links inline. |
| `overview-desktop.png` | 08b — Tiled, refined / Overview — desktop | `oYMl7` | The signed-in app at 1440, 4-column grid. Headline is generated from stats (≤60 characters, T29 templates). Now playing is ink, polls /api/now-playing every 15s while visible and hides when nothing plays (headline then spans 4 columns). Tiles count up on load and tween on range change. |
| `overview-mobile.png` | P0.1 — Overview — mobile | `ZcQXa` | 390: top bar is wordmark + avatar only, range control sticks under it, tiles are 2×2 compact (no sub text), charts full width (30 paired bars, previous period in --color-prev), top tracks/artists become lists, mini player + 4-tab bar are fixed and respect env(safe-area-inset-bottom). Chart scrolls horizontally beyond 390 in the real build; here it is drawn at full width. |
| `signin-desktop.png` | P0.1 — Sign in — desktop | `Oqf0H` | Relogin state: the butter notice appears when a stored connection expires (?error=relogin). One button per enabled service, last-used first; sign-in creates the account on first use. Service names are text with a neutral glyph — no brand marks outside the sign-in buttons. |
| `signin-error-desktop.png` | P0.1 — Sign in, error — desktop | `b59IeS` | Error state for ?error= codes (access_denied, state_mismatch, token_expired, internal). Copy keeps today's wording from src/lib/authorization.ts; the notice sits above the buttons and is announced politely. Focus moves to the notice on arrival. |
| `signin-mobile.png` | P0.1 — Sign in — mobile | `Ze8qP` | 390 relogin state: heading 34, four 48px buttons (44px minimum), notice under them, legal links at the bottom. No tab bar — this is a signed-out page. |
| `signin-error-mobile.png` | P0.1 — Sign in, error — mobile | `jSo0R` | Same page with the error banner above the buttons. |
| `top-desktop.png` | P0.1 — Top music — desktop | `ecB7j` | Tabs Tracks/Artists/Albums, range 4 weeks → all time, source selector (Your history / Spotify's ranking / Last.fm's ranking) with one explanatory line. Rows show plays for history and an "Open in <service>" action. Keyboard shortcuts (j/k, Enter, 1/2/3, t, ?) live only in the help popover — intentionally not on the page. Infinite list pages in with stagger on the first page only. |
| `top-mobile.png` | P0.1 — Top music — mobile | `OdTmD` | 390: range as a full-width Segmented, tabs + source on one row, rows become a compact list. The source explanation shortens to one line. |
| `library-desktop.png` | P0.1 — Library — desktop | `QbvSR` | Hub at 1440: Transfer (2 cols), Back up, Restore; Import history (3 cols) with four sources and "How to get this file" guidance; Last.fm backfill status; Export your plays; Recent jobs with a running job's inline progress. Transfer and backup are hidden or disabled when feature-transfers is off. |
| `transfer-from-desktop.png` | P0.1 — Transfer, from — desktop | `fXrWG` | Step 1 of 5. Connected services that can read a library; Last.fm is disabled with its reason; "A backup file" is the upload path. Selection is a 2px ink border plus a check. |
| `transfer-what-desktop.png` | P0.1 — Transfer, what — desktop | `fy0xH` | Step 2 of 5. Searchable playlist checklist with track counts; rail totals update live; items the target cannot take are flagged before the target is chosen, then disabled with a reason once it is. Empty search has its own state: "No playlists match". |
| `transfer-to-desktop.png` | P0.1 — Transfer, to — desktop | `yEK5k` | Step 3 of 5. Only services with libraryWrite; "Needs permission" is the reconnect/scope path (ensureWriteScopes). Inline "Connect another service" avoids leaving the wizard. |
| `transfer-options-desktop.png` | P0.1 — Transfer, options — desktop | `zVfye` | Step 4 of 5. Auto-accept confident matches (default on, threshold 80%), optional playlist-name prefix with a live preview, skip duplicates (default on). Rail is the final summary, including the "you can close this tab" promise. |
| `transfer-mobile.png` | P0.1 — Transfer — mobile | `SZ8ZT` | Step 2 on 390: 5-segment progress, sticky footer with the selection count and Continue. The footer sits above the safe area; the system back gesture maps to Back. |
| `job-progress-desktop.png` | P0.1 — Job progress — desktop | `cM47u` | Running job at 62%: phase stepper, big determinate bar, three counters, streaming list of recent matches. The bar eases to each new value; new rows fade up. Reloading mid-job restores from the snapshot. |
| `job-quota-wait-desktop.png` | P0.1 — Job quota wait — desktop | `jhRuN` | YouTube daily limit: paused chip, butter banner with the local resume time, progress kept, queue size in the rail. Nothing to do — it resumes automatically; "Change" opens the resume-time options, "Switch to Apple Music" re-targets the remaining tracks. |
| `job-review-desktop.png` | P0.1 — Job review — desktop | `EqvGw` | Needs review / Not found / Matched tabs; source left, best candidate right with confidence %, Accept, More options (other candidates + manual search + Skip), bulk actions in the rail, sticky footer. Keyboard: ↑↓ move, Enter accept, S skip. Resolving a row collapses it with a layout animation. |
| `job-results-desktop.png` | P0.1 — Job results — desktop | `KNHdk` | Complete: Added / Skipped / Failed tiles, per-playlist rows with Open in <service>, Download report and Retry for the partial playlist. Summary tiles pop in with a spring; reduced motion makes them appear. |
| `job-failed.png` | P0.1 — Job failed — desktop | `Urauv` | Upstream failure: coral banner names the cause and says what is safe, counters keep what was written, "What is left" lists untouched playlists, primary action retries from the stop point without duplicating. |
| `job-progress-mobile.png` | P0.1 — Job progress — mobile | `NxzaT` | 390 running job: phase segments, count, bar, three compact counters, streaming list, cancel link. The "you can close this tab" note sits between the bar and the list. |
| `job-review-mobile.png` | P0.1 — Job review — mobile | `xhy8u` | 390 review: tabs, one card per item (source above candidate), Accept / Skip / More, sticky footer with the remaining count and Continue. More options opens a bottom sheet. |
| `job-results-mobile.png` | P0.1 — Job results — mobile | `Uuxvn` | 390 complete: three compact tiles, per-playlist rows with Open / Retry, Retry failed and Download report stacked full width. |
| `settings-profile-desktop.png` | P0.1 — Settings, profile — desktop | `jOiis` | Display name, username with live availability and validation reasons, avatar toggle, public toggle (off = link 404s), block toggles, period, and a live preview of the public card with Copy link / Share. Hidden entirely when feature-public-profiles is off. |
| `settings-connections-desktop.png` | P0.1 — Settings, connections — desktop | `zzOcm` | One card per enabled service plus any linked identity whose flag is off (shown Paused). Status, history-sync switch with consent copy, last sync, permissions with Allow, Reconnect, Disconnect. The last remaining identity cannot be disconnected — the note explains it is how you sign in. |
| `settings-data-desktop.png` | P0.1 — Settings, data — desktop | `UVe8H` | Export plays as JSON/CSV, delete account with a typed confirmation (username or "delete"), and the retention table (backups 24h, uploads 7 days, deleted accounts within 24h). The delete button stays disabled until the name matches. |
| `settings-mobile.png` | P0.1 — Settings — mobile | `uREim` | 390 profile tab: tab bar switches Profile / Connections / Data, fields stack full width, preview card below, Copy link / Share side by side, app tab bar at the bottom. |
| `disconnect-dialog.png` | P0.1 — Disconnect dialog | `m4BQb` | Modal over Settings. Default is "Keep history from <service>"; the destructive option states the exact play count and cannot be undone. Escape and backdrop click cancel; focus is trapped and returns to the Disconnect button. |
| `merge-desktop.png` | P0.1 — Merge — desktop | `JT47W` | Offer after signing in with a second service: both accounts' summaries, which one is kept, and what merging does (combine histories, keep connections, close the other). Merge is irreversible but loses no plays. |
| `merge-mobile.png` | P0.1 — Merge — mobile | `hVD5v` | 390 stacked version, arrow points down, actions full width. |
| `profile-public-desktop.png` | P0.1 — Profile public — desktop | `hwICS` | /@danalopez at 1440: avatar, display name, handle, period chip, Share, enabled blocks as tiles, top artists and top tracks, footer CTA. Blocks disabled in Settings simply do not render. Private or unknown names return the same 404. |
| `profile-public-mobile.png` | P0.1 — Profile public — mobile | `TdjJY` | 390 public page: compact tiles, stacked lists, ink CTA card. |
| `share-menu.png` | P0.1 — Share menu | `V90Opo` | Opens from Overview, the public page and Settings → Profile. Web Share API first on supported devices, otherwise this menu: copy link, X, Bluesky, Threads, Facebook, Reddit, WhatsApp, email, and Download image for the owner (/api/me/card.png). Copy shows a toast. |
| `og-card-user.png` | P0.1 — OG card, user | `cijQz` | 1200×630 social card for /@username. Rendered server-side with Satori: paper ground, glyph + live wordmark, display name (truncated to one line, then smaller), handle, three totals, top five artists. Cached and versioned with ?v=<summary_version>. |
| `og-card-site.png` | P0.1 — OG card, site | `X3L0Q` | 1200×630 site card for the landing page and default shares; siteImage → /og.png?v=<build hash>. |
| `story-desktop.png` | P0.1 — Story — desktop | `FMtcZ` | Desktop story viewer: one 390×693 slide centred on ink, arrows either side, 8 progress segments. Arrow keys and click advance; Escape closes and restores focus. |
| `story-mobile.png` | P0.1 — Story — mobile | `KUG5j` | All eight slide types side by side, in order: intro, time, topArtist, topTrack, hours, streak, busiest, summary. Data comes from /api/stats/*; slides with no data are skipped, so a story always has at least intro + summary. Tap/hold to pause, swipe to dismiss. |
| `legal-desktop.png` | P0.1 — Legal — desktop | `yNFcs` | Privacy policy draft with a contents rail and 760px measure. Covers accounts, what is read from each service, in-browser imports, opt-in public profiles, retention, the YouTube API Services disclosures (Terms, Google Privacy Policy, revoke link), no AI, and deletion. The text is a draft and needs Oscar's review before cutover. |
| `legal-mobile.png` | P0.1 — Legal — mobile | `rjDvS` | 390 version; contents collapse into a disclosure. Same text, same links. |
| `404-desktop.png` | P0.1 — 404 — desktop | `j717Z` | Unknown path, private profile and unknown username all render this page with a 404 status, so a private page cannot be detected by response. |
| `404-mobile.png` | P0.1 — 404 — mobile | `D0z2Xf` | 390 version with full-width actions. |
| `empty-no-history.png` | P0.1 — Empty, no history — desktop | `z6cCN` | Overview with history off: generated fallback headline, tiles that read "—" instead of zeros, a ghost chart showing where the data will go, and a rail that turns history on in three steps. The ghost bars are --color-prev, no shimmer here (nothing is loading). |
| `empty-no-connections.png` | P0.1 — Empty, no connections — desktop | `h6WRV` | Library with no services: connect rows for each enabled service, and Transfer / Back up / Import shown at 60% with "Connect a service first". Signing out is impossible from here because there is nothing to sign in with. |
| `logo-board.png` | P0.1 — Logo, final (H) | `R7UiB` | Logo board: construction grid, tiles, mono variants, clear space and min sizes. Assets live in design/logo/. |

## States and behaviour that a still cannot show

- **Hover / press**: pointer devices only — tiles and cards lift 2px with a soft shadow, table rows tint `--color-prev`, buttons scale to .97 for 100ms. Never on touch.
- **Focus**: every interactive element has a 2px cobalt focus ring with a 2px paper offset; the ring is never removed.
- **Loading**: skeletons match final sizes (no spinners, no layout shift), shimmer 1.2s, then a 160ms cross-fade. The Overview shows tile, chart and list skeletons in the real shapes.
- **Toasts**: job finished, copied link, errors. Top-right on desktop, bottom above the tab bar on mobile, swipe to dismiss.
- **Sheets**: mobile "More options", custom range dates, and share fall back to a bottom sheet with drag-to-dismiss (spring, backdrop opacity tied to the drag).
- **Page transitions**: View Transitions — old page fades 4px down, new page 8px up, chrome stays put (`view-transition-name: app-chrome`); the nav pill and Segmented pill slide between positions.
- **Reduced motion**: no transforms or view transitions; opacity fades ≤120ms; numbers jump to their final values.
- **Live data**: Now playing polls every 15s while visible; job progress streams over SSE; a job finishing elsewhere raises a toast plus a Library badge (`result_seen`).
- **Empty and error copy**: every empty state says what will appear and how to get it; every error keeps today's helpful wording from `src/lib/authorization.ts`.

## Not designed in this pass

- The command palette (`⌘K`), the keyboard-shortcuts popover, the custom-range date sheet and the CSV column-mapping step are behaviours described in the task files but have no dedicated frame; they reuse Card, Sheet, Segmented and field styling from the frames above.
- Hover, focus, loading and toast states are specified in DESIGN.md → Motion and in the notes column rather than drawn.
