# Redesign progress

Maintained by the orchestrator pipeline. Implementation model: `opencode-go/deepseek-v4.1-flash`.

P0.2 to P0.4 and T40 (production cutover) are Oscar's; T41 runs 14 days after cutover.

| Task | Title | Status | Branch | Session | Notes |
|---|---|---|---|---|---|
| P0.1 | Design remaining screens in Pen | merged | - | ses_dab97e587ffedykvoFALNC0ILX | Saved the Pen document and finished the export pass. Final report:  **Frames created (42, all named `P0.1 — …`, placed below the existing boards without overlap):** Landing — mobile · Overview — mobile · Sign in — desktop / mobile · Sign in, error — desktop / mobile · Top music — desktop / mobile ·  |
| T38 | Maintenance mode and announcement | merged | rd/t38-maintenance-mode | ses_dab97ce22ffeuTyTvP7vcryl3v | Open questions: MIGRATION.md steps 10 and 12 call /api/admin/* while MAINTENANCE_MODE is on, but T38 holds every /api/* route with a 503. Either those steps must set MAINTENANCE_MODE=allow:<operator ip> (the shipped mechanism) or the admin routes need an explicit maintenance bypass — the docs do not |
| T01 | Bindings, exports and typed env | merged | rd/t01-bindings-and-config | ses_dab97ce1effeK0CGJlGglTMcVn | Open questions: Oscar should confirm the exact Apple secret names when setting P0.4 secrets; if T15 needs a single PEM/`.p8` secret instead of APPLE_PRIVATE_KEY, the config and .dev.vars.example must be updated together.; PUBLIC_ORIGIN is the production origin for every mode, as ARCHITECTURE specifi |
| T04 | Crypto utilities | merged | rd/t04-crypto | ses_dab97cfbeffekvFK6xCmm8DBO6 |  |
| T02 | Flags service and `/api/config` | merged | rd/t02-flags | ses_dab79c70effexMJbzFF1wPnDsu | Open questions: Should /api/config expose per-account flags on the public endpoint once sessions exist (i.e. evaluate with accountId), or always report the anonymous view? The contract currently permits either, and T05/T26 must decide the caching headers if the answer becomes account-specific.; The  |
| T03 | D1 global schema and repositories | merged | rd/t03-d1-schema | ses_dab79c846ffeiq9rCnJ0SvSP4Q | Open questions: One active username per account is still an application invariant, not a schema constraint (a partial unique index on `usernames(account_id) where status='active'` would enforce it). Left out to keep the DDL verbatim; T23 or T41 could propose it in its own migration.; `updateTokens`  |
| T05 | Sessions and auth middleware | merged | rd/t05-sessions | ses_dab4a4ba4ffegrSIvpxP0sn7wC | Open questions: ARCHITECTURE §5 makes the session cookie always `Secure`, but local dev is served over http://localhost. Chrome/Firefox accept Secure cookies for localhost, Safari may not. T11 (sign-in) should decide whether development drops Secure for localhost origins; T05 follows the architectur |
| T06 | UserStore Durable Object | merged | rd/t06-userstore | ses_dab79c892ffeMiZs58gvydBCSr | Open questions: ARCHITECTURE §4 should be updated to list `idx_plays_duplicate`; docs/redesign is off-limits for this task.; Anyone with pre-existing local `.cloudflare/state` from this branch should delete it: v1 changed in place, so an already-migrated local store keeps schema_version 1 without th |
| T07 | Port stats queries to UserStore | merged | rd/t07-stats-port | ses_dab40b255ffeP7Ic2t7dkwyWb2 | merged with unresolved review items: `readTopAlbumPage` groups only by `t.album`, so different albums that share a title merge into one row. Common examples are "Greatest Hits", "Live", "Unplugged" and "Deluxe Edition". Their listens and track counts get summed, and `min(t.artists)` / `max(t.image_u |
| T08 | UpstreamLimiter Durable Object | merged | rd/t08-limiter | ses_dab53ce16ffe6S4s51p2USEEHG | Open questions: Whether a provider-issued pause longer than 15 minutes should be persisted for its full duration is still a policy call; current behaviour clamps and re-pauses on the next 429.; No product/privacy choices were needed for this task. Not done: Live Durable Object run under miniflare (S |
| T09 | Jobs API and JobHub live progress | merged | rd/t09-jobs | ses_dab40006affedp2q78zTPiQMz0 | Open questions: T05's `withAccount` should replace `src/server/jobs/session.ts`; until then the jobs routes do not roll session expiry or `accounts.last_seen_at`.; JobHub storage and `job_items` are not deleted when the nightly jobs cleanup removes the D1 row; this needs a retention decision and a c |
| T10 | Music service abstraction | merged | rd/t10-service-abstraction | ses_dab3711e3ffeLi3N8VMwIvAYDt | Open questions: `IdentityTokens.get` still does not check `identity.status`, and a successful refresh does not reset `reauth_required` to `active`. T11/T33 should decide whether reconnect or a successful refresh clears the status.; A 401 from `serviceFetch` does not itself mark the identity `reauth_ |
| T11 | OAuth framework and identity linking | merged | rd/t11-oauth | ses_daafa0255ffe8KyWACBTno0XJo | Open questions: Orphaned-account cleanup from a lost create-account race still only logs with console.warn. Failing the sign-in for a cleanup hiccup is worse, but the rule against swallowed errors suggests a job or alert path; recommend a small follow-up (e.g. delete via the nightly job).; T05's log |
| T12 | Spotify service | merged | rd/t12-spotify | ses_daaed0119ffez8cgI7PeqOM9G3 | Open questions: For Oscar: verify that PUT /me/library accepts spotify:artist URIs before follows ship. Spotify's Save Items reference lists track, album, episode, show, audiobook, user and playlist URIs but not artist, while the migration guide says PUT /me/following folds into /me/library.; Deleti |
| T13 | Sync engine | review | rd/t13-sync-engine | ses_daad47e83ffeoOUMNFRgONz4Zc |  |
| T14 | Last.fm service and backfill | merged | rd/t14-lastfm | ses_daade49d4ffeTdLlyfCzyJrdzz | Open questions: Should a page-level ServiceUnauthorized (key revoked mid-run, after the pre-flight succeeded) mark the connection reauth_required too? Doing so cleanly needs the step failure's tag to survive the Workflow boundary, e.g. encoding it in the thrown message.; Should linking a Last.fm acc |
| T15 | Apple Music service | review | rd/t15-apple-music | ses_daad68116ffeish26cE0Ql5L13 |  |
| T16 | YouTube Music service | in progress | rd/t16-youtube-music | ses_daacf8ed1ffeuU475SO1eJAJIH |  |
| T17 | SoundCloud service | todo | rd/t17-soundcloud |  |  |
| T18 | File history imports | merged | rd/t18-file-imports | ses_daafa0219ffebyutPUnIutXyHt | Open questions: Abandoned file-import jobs stay in an active state (and occupy one of the two job slots) until resumed or cancelled; T18 adds no stale-import timeout. T09/T39 should decide on a sweep or expiry.; T14's HistoryImportWorkflow currently receives every 'import' job, including client-driv |
| T19 | Track matching engine | merged | rd/t19-matching | ses_daafa01aeffe4LJNaJdCE5xv1u | Open questions: Should a cached match ever be refreshed (catalog changes, or a user re-deciding a review differently)? There is no `refresh` option today; T20 can overwrite the row via MatchCache if it needs one.; Should the cache store enough target metadata (title/artists/album/image) to return a  |
| T20 | Transfer workflow | todo | rd/t20-transfers |  |  |
| T21 | Backups and restore | todo | rd/t21-backups-restore |  |  |
| T22 | Account merge | todo | rd/t22-account-merge |  |  |
| T23 | Profiles and usernames | merged | rd/t23-profiles-usernames | ses_daafa0243ffe0KIeYgpzcesILe | Open questions: Should the username availability limiter move to the Workers rate-limit binding when P0.4 adds it? Today it is per-isolate (20/min per cf-connecting-ip), which stops one colo but not a distributed spray.; Should GET /@:username itself check feature-public-profiles, and with which tar |
| T24 | OG and share card images | merged | rd/t24-og-images | ses_daaf13471ffe1eQjrSFJVuQAbH | Open questions: Should a public profile with zero listens render a card at all? The route currently renders zeros (and no artists card); that is a product call for T34's public page rather than an image-route behaviour.; If Spotistats moves to the spotistats.app domain, the site card footer should s |
| T25 | Design system, tokens and motion primitives | merged | rd/t25-design-system | ses_daaeeff58ffe38Sx81hC8V8nGw | Open questions: The gallery shows five ranges; a page that adds Custom at 390 gets the control's horizontal scroll. Confirm T29's mobile range set stays at five.; The story palette is coral as an interim replacement for the removed Spotify green; confirm T35 keeps coral for the redesigned story.; If |
| T26 | App shell, routing and navigation transitions | todo | rd/t26-app-shell |  |  |
| T27 | Landing page | todo | rd/t27-landing |  |  |
| T28 | Sign-in, connect and merge screens | todo | rd/t28-signin-connect |  |  |
| T29 | Overview page | todo | rd/t29-overview |  |  |
| T30 | Top music page | todo | rd/t30-top-music |  |  |
| T31 | Library hub | todo | rd/t31-library |  |  |
| T32 | Transfer wizard and job page | todo | rd/t32-transfer-ui |  |  |
| T33 | Settings | todo | rd/t33-settings |  |  |
| T34 | Public profile page and sharing | todo | rd/t34-public-profile |  |  |
| T35 | Story, legal pages and 404 | todo | rd/t35-story-legal |  |  |
| T36 | Motion and polish pass | todo | rd/t36-motion-polish |  |  |
| T37 | Legacy data migration workflow | todo | rd/t37-legacy-migration |  |  |
| T39 | QA scenarios | todo | rd/t39-qa-scenarios |  |  |
