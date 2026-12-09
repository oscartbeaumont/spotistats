# Architecture

## 1. Overview

One Worker (`spotistats`) serves everything: server-rendered Solid pages, the `/api/*` Effect `HttpApi`, OAuth callbacks, cron, the queue consumer, Durable Objects and Workflows.

```
Browser ── HTTPS ──> Worker (SSR + /api + /@user + OG)
                       │
      ┌────────────────┼────────────────┬──────────────────┬───────────────┐
      ▼                ▼                ▼                  ▼               ▼
  D1 (global)    UserStore DO      JobHub DO         Workflows        R2 FILES
  accounts,      one per account:  one per job:      import, transfer, uploads/ (7d)
  identities,    plays, tracks,    live progress     backup, merge,   backups/ (24h)
  sessions,      stats queries     over WebSocket    legacy migration
  usernames,
  profiles, jobs,       UpstreamLimiter DO (one per service): rate limits + daily quotas
  match cache           Flagship FLAGS: service and feature flags
                        Queue + cron: periodic history sync
```

**Why per-user Durable Objects.** D1 is at 4.98 GB of 10 GB with one service. Plays only ever get queried for one account at a time, so each account gets its own SQLite database (a `UserStore` Durable Object, 10 GB each) holding only its plays and the tracks it has played. Stats queries run next to the data, deleting an account is one call, and global D1 shrinks to a few MB of account metadata.

## 2. Cloudflare configuration (T01)

`cloudflare.config.ts` gains:

| Binding / export | Kind | Purpose |
|---|---|---|
| `DB` | D1 (existing) | Global data (section 3) |
| `USER_STORE` | Durable Object `UserStore`, `storage: "sqlite"` | Per-account history (section 4) |
| `JOB_HUB` | Durable Object `JobHub`, `storage: "sqlite"` | Live job progress (section 8) |
| `UPSTREAM_LIMITER` | Durable Object `UpstreamLimiter`, `storage: "sqlite"` | Per-service rate limits and quotas (section 6.4) |
| `HISTORY_IMPORT` | Workflow `HistoryImportWorkflow` | Last.fm backfill, server-side imports |
| `TRANSFER` | Workflow `TransferWorkflow` | Match → review → write |
| `BACKUP` | Workflow `BackupWorkflow` | Library → archive in R2 |
| `MERGE` | Workflow `MergeAccountsWorkflow` | Account merge |
| `LEGACY_MIGRATION` | Workflow `LegacyMigrationWorkflow` | One-off cutover migration coordinator |
| `MIGRATE_USER` | Workflow `MigrateUserWorkflow` | One legacy user per instance, started by the coordinator |
| `FILES` | R2 bucket `spotistats-files` | `uploads/` (lifecycle 7 days), `backups/` (lifecycle 1 day) |
| `FLAGS` | Flagship, app `spotistats` | Section 9 |
| `SPOTISTATS_QUEUE` | Queue (existing `spotistats`) | Sync fan-out, renamed from `SPOTIFY_SYNC_QUEUE` |
| Cron `*/15 * * * *` | existing | Enqueue due syncs |
| Cron `17 3 * * *` | new | Daily: token expiry checks, username releases, job cleanup |

Workflow exports set `limits: { steps: 10000 }`; the default step cap is too low for large libraries.

Secrets (set by Oscar in P0.4 and the service issues): `TOKEN_ENCRYPTION_KEY` (32 random bytes, base64), `ADMIN_TOKEN`, `SPOTIFY_CLIENT_SECRET`, `APPLE_*`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `LASTFM_API_KEY`, `LASTFM_SHARED_SECRET`, `SOUNDCLOUD_CLIENT_ID`, `SOUNDCLOUD_CLIENT_SECRET`. Plain text vars: `SPOTIFY_CLIENT_ID` (replaces `VITE_SPOTIFY_CLIENT_ID`; the browser no longer talks to Spotify), `MAINTENANCE_MODE` (`"on"`/`"off"`), `PUBLIC_ORIGIN` (`https://spotistats.otbeaumont.me`).

Preview deploys keep no triggers (as today). OAuth only works on the production origin and on `localhost` redirect URIs registered per service; previews show the signed-out pages and fixture-driven QA.

## 3. Global data (D1)

New migration `migrations/0003_accounts.sql`. Legacy `spotify_*` tables stay untouched until T41.

```sql
create table accounts (
  id text primary key,                 -- ULID
  display_name text not null,
  avatar_url text,
  timezone text not null default 'UTC',-- IANA, set from the browser on sign-in
  created_at integer not null,
  updated_at integer not null,
  last_seen_at integer not null,       -- drives the 6-month sync auto-pause
  deleted_at integer
);

create table identities (
  id text primary key,                 -- ULID
  account_id text not null references accounts(id) on delete cascade,
  service text not null,               -- 'spotify' | 'apple-music' | 'youtube-music' | 'lastfm' | 'soundcloud'
  external_user_id text not null,      -- Spotify id, Apple 'sub', Google 'sub', Last.fm username, SoundCloud urn
  display_name text,
  email text,
  avatar_url text,
  scopes text not null default '',     -- space-separated granted scopes
  access_token_enc text,               -- AES-GCM, see section 10
  access_expires_at integer,
  refresh_token_enc text,              -- or Apple Music User Token / Last.fm session key
  status text not null default 'active', -- 'active' | 'reauth_required' | 'revoked'
  history_sync text not null default 'off', -- 'on' | 'off' | 'paused' (auto-paused after 6 months unseen)
  history_consented_at integer,
  sync_cursor text,                    -- service-specific (e.g. Spotify 'after' ms, Last.fm 'from' s, Apple last-seen ids)
  next_sync_after integer not null default 0,
  last_sync_at integer,
  last_error text,
  created_at integer not null,
  updated_at integer not null,
  unique (service, external_user_id)
);
create index idx_identities_account on identities(account_id);
create index idx_identities_due on identities(history_sync, next_sync_after);

create table sessions (
  id text primary key,                 -- SHA-256 hex of the cookie token
  account_id text not null references accounts(id) on delete cascade,
  created_at integer not null,
  expires_at integer not null,         -- rolling 30 days
  last_seen_at integer not null,
  user_agent text
);
create index idx_sessions_account on sessions(account_id);

create table oauth_states (
  id text primary key,                 -- random state value
  service text not null,
  intent text not null,                -- 'signin' | 'link' | 'scopes'
  account_id text,                     -- set for link/scopes
  code_verifier text,                  -- PKCE where the service supports it
  requested_scopes text not null,
  return_to text not null,
  created_at integer not null,
  expires_at integer not null          -- 10 minutes
);

create table usernames (
  name text primary key,               -- lowercase
  account_id text references accounts(id) on delete set null,
  status text not null,                -- 'active' | 'redirect' | 'held'
  redirect_to text,                    -- new name while status = 'redirect'
  hold_until integer,                  -- 'redirect' and 'held' names are unavailable until this time
  created_at integer not null
);
create index idx_usernames_account on usernames(account_id);

create table profiles (
  account_id text primary key references accounts(id) on delete cascade,
  username text,                       -- current active name
  is_public integer not null default 0,
  show_totals integer not null default 1,
  show_top_artists integer not null default 1,
  show_top_tracks integer not null default 1,
  show_avatar integer not null default 0,
  period text not null default '30d',  -- '30d' | '6m' | '1y' | 'all'
  summary_version text,                -- hash of the last public summary, busts OG cache
  last_renamed_at integer,
  updated_at integer not null
);

create table jobs (
  id text primary key,                 -- ULID
  account_id text not null references accounts(id) on delete cascade,
  kind text not null,                  -- 'import' | 'transfer' | 'backup' | 'restore' | 'merge' | 'migrate' (admin only)
  status text not null,                -- 'queued' | 'running' | 'needs_review' | 'writing' | 'waiting_quota' | 'succeeded' | 'failed' | 'cancelled'
  params_json text not null,           -- validated by Effect Schema per kind
  progress_json text,                  -- last snapshot, mirrors JobHub
  result_json text,
  error text,
  workflow_instance_id text,
  result_seen integer not null default 0,
  created_at integer not null,
  updated_at integer not null,
  finished_at integer
);
create index idx_jobs_account on jobs(account_id, created_at desc);
create index idx_jobs_active on jobs(account_id, status);

create table match_cache (
  source_key text not null,            -- 'isrc:USRC17607839' or 'spotify:4uLU6hMCjMI75M1A2tKUQC' or 'norm:artist|title|duration_bucket'
  target_service text not null,
  target_id text not null,
  confidence real not null,
  updated_at integer not null,
  primary key (source_key, target_service)
);
```

Repositories live in `src/server/db/*.ts`, one Effect service per table group (`Accounts`, `Identities`, `Sessions`, `Usernames`, `Profiles`, `Jobs`, `MatchCache`), using `SqlClient` like `insights.ts`.

## 4. Per-account history (UserStore Durable Object)

`src/server/userStore/UserStore.ts`. One instance per account: `env.USER_STORE.get(env.USER_STORE.idFromName(accountId))`. It is called over **RPC** (Durable Object methods), never over HTTP.

The SQL logic lives in pure modules that take a minimal `Sql` interface (`exec(query, ...params)`), so tests run the same code on `node:sqlite` the way `src/server/sqliteD1.ts` does for D1. If `@effect/sql-sqlite-do` for Effect 4 is available and fits, wrap `ctx.storage.sql` with it; otherwise write a 50-line adapter.

### Schema (UserStore migration v1)

```sql
create table meta (key text primary key, value text not null); -- schema_version, account_id, timezone, legacy_migrated_at

create table tracks (
  id integer primary key,
  norm_key text not null unique,       -- normalise(primary artist) || '|' || normalise(title), section 7.1
  title text not null,
  artists text not null,               -- JSON array of display names, primary first
  album text,
  duration_ms integer,
  isrc text,
  image_url text
);
create index idx_tracks_isrc on tracks(isrc);

create table track_sources (
  track_id integer not null references tracks(id),
  service text not null,
  external_id text not null,
  url text,
  primary key (service, external_id)
);
create index idx_track_sources_track on track_sources(track_id);

create table track_artists (
  track_id integer not null references tracks(id),
  position integer not null,
  name text not null,
  primary key (track_id, position)
);
create index idx_track_artists_name on track_artists(name);

create table plays (
  id integer primary key,
  track_id integer not null references tracks(id),
  played_at_ms integer not null,       -- start time where known (see dedupe)
  ms_played integer,                   -- from file imports; null from APIs
  source text not null,                -- 'spotify' | 'apple-music' | 'lastfm' | 'file:spotify-extended' | 'file:apple-activity' | 'file:youtube-takeout' | 'file:archive' | 'file:csv'
  source_play_id text not null,        -- stable id from the source, or hash(source, track, played_at_ms)
  precision text not null default 'exact', -- 'exact' | 'approx'
  duplicate_of integer references plays(id),
  context text,                        -- e.g. playlist/album uri when the source gives one
  unique (source, source_play_id)
);
create index idx_plays_time on plays(played_at_ms) where duplicate_of is null;
create index idx_plays_track on plays(track_id) where duplicate_of is null;
```

There is no `raw_json` anywhere. Everything the app shows comes from these columns.

### RPC surface

```ts
ingest(batch: IngestBatch): { inserted: number; duplicates: number; skipped: number }
insights(q: InsightsQuery): Insights          // same shape as today's /api/account/stats/insights
weeklyHistory(q): WeeklyHistory               // ported from tracking.ts
weeklyInsights(weekStart): WeeklyInsights
top(q: { kind: 'tracks'|'artists'|'albums'; range; limit; offset }): TopPage
recent(limit): RecentPlay[]
publicSummary(period): PublicSummary          // section 11
exportPlays(cursor, limit): { rows; nextCursor }
counts(): { plays; tracks; firstPlayedAtMs; lastPlayedAtMs; bySource }
deleteSource(source): { deleted }
deleteAll(): void                             // also calls ctx.storage.deleteAll()
setTimezone(tz): void
```

### Dedupe (merged history)

Two sources can report the same play: Spotify's API (`played_at` is when the track **finished**) and Last.fm (scrobble time is when it **started**). On insert:

1. Resolve the track by `track_sources(service, external_id)`, else by `isrc`, else by `norm_key`. Create it if missing.
2. Normalise the timestamp to start time: Spotify API plays use `played_at_ms - duration_ms` when the duration is known.
3. Look for a canonical play (`duplicate_of is null`) of the same `track_id` from a **different** source within `window = max(180s, duration_ms + 120s)`.
4. If one exists: if the new play is `exact` and the existing one is `approx`, the new play becomes canonical and the old one gets `duplicate_of = new.id`. Otherwise the new play is stored with `duplicate_of = existing.id`.
5. Plays from the **same** source never dedupe against each other (repeat listens are real).

All stats queries filter `duplicate_of is null`. "Delete plays from this source" removes that source's rows and re-promotes any duplicates they were shadowing (one SQL pass in a transaction).

### Stats queries

T07 ports the existing SQL from `src/server/insights.ts` and `src/server/tracking.ts` (weekly) to this schema and keeps the existing test fixtures passing: same inputs, same outputs. Hours and weekdays use the account timezone stored in `meta` (today's code is UTC-based; the port adds the timezone parameter and a test for it).

## 5. Accounts, sessions and sign-in

- Cookie `ss_session`: 32 random bytes, base64url; `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`. D1 stores only `sha256(token)`. Rolling: `expires_at` and `last_seen_at` extend at most once an hour.
- Mutating `/api` requests also require `Origin` to equal `PUBLIC_ORIGIN` (CSRF), on top of `SameSite=Lax`.
- `withAccount(handler)` replaces `withUser`; it resolves the session, loads the account, and updates `accounts.last_seen_at` at most hourly.
- `GET /api/session` returns `{ account, identities[] (no tokens), flags }` or 401.
- **Legacy sessions:** the new client deletes the `auth` key from `localStorage` on boot. If one was present it sets `sessionStorage['ss-relogin-notice']`, and `/signin` shows "We've rebuilt Spotistats. Sign in again; your listening history is safe."

### OAuth (T11)

`GET /api/auth/:service/start?intent=signin|link|scopes&access=read|write&return=/path`

1. Check the service flag; disabled services return 404.
2. Create an `oauth_states` row (random state, PKCE verifier where supported, requested scopes, intent, current account for link/scopes, sanitised `return` path).
3. Redirect to the provider.

`GET|POST /api/auth/:service/callback` (Apple uses `form_post`):

1. Load and delete the state row (single use, 10 minutes). Exchange the code and fetch the identity.
2. Upsert the identity tokens (encrypted).
3. Resolve the outcome:
   - **signin**, identity exists → create a session for its account.
   - **signin**, new identity → create an account (display name and avatar from the identity) plus a private `profiles` row, then create a session.
   - **link**, identity is new or already on this account → attach it.
   - **link**, identity belongs to **another** account → redirect to `/settings/connections/merge?token=…`. The token is a signed, 10-minute merge offer naming both accounts. See T22.
   - **scopes** → update scopes, return to `return`.
4. Redirect to `return` (default `/`).

Scope sets live with each service (section 6.3): `read` for sign-in and sync, `write` added incrementally before a restore or transfer into that service. The UI checks `identity.scopes` and, if write scopes are missing, sends the user through `start?intent=scopes&access=write` first.

Apple is a two-part flow: **Sign in with Apple** gives the identity (`sub`), then MusicKit JS in the browser calls `authorize()` with a developer token from `GET /api/apple/developer-token`, and posts the Music User Token to `POST /api/connections/apple-music/music-token`. Both steps are needed before the Apple identity is usable.

## 6. Music services

### 6.1 Shared model

`src/server/services/model.ts` (Effect Schema, shared with the client where useful):

```ts
type ServiceId = 'spotify' | 'apple-music' | 'youtube-music' | 'lastfm' | 'soundcloud'

TrackRef    { service; id; isrc?; title; artists: string[]; album?; durationMs?; imageUrl?; url? }
AlbumRef    { service; id; upc?; title; artists: string[]; imageUrl?; url? }
ArtistRef   { service; id; name; imageUrl?; url? }
PlaylistRef { service; id; name; description?; public?; collaborative?; ownedByUser: boolean; trackCount?; imageUrl?; url? }
HistoryPlay { track: TrackRef; playedAtMs; msPlayed?; precision: 'exact'|'approx'; sourcePlayId }
NowPlaying  { track: TrackRef; progressMs?; isPlaying: boolean }
```

### 6.2 Errors (declared, shared)

`ServiceUnauthorized` (token rejected → identity `reauth_required`), `ServiceScopeMissing { scopes }`, `ServiceRateLimited { retryAfterMs }`, `ServiceQuotaExhausted { resetsAtMs }`, `ServiceNotSupported { capability }`, `ServiceUpstreamError { status; message }`, `ServiceDisabled`.

### 6.3 Interface and capabilities

Each service is an Effect service built from parts; optional parts are `Option`s, and capabilities describe what each part can do so the UI and workflows never call something a service lacks.

```ts
interface MusicService {
  id: ServiceId
  capabilities: Capabilities
  auth: OAuthProvider                     // authorizeUrl, exchangeCode, refresh, identity, scopes: { read; write }
  history: Option<HistorySource>          // fetchSince(identity, cursor) => Stream<HistoryPlay[]> + nextCursor
  backfill: Option<HistoryBackfill>       // full-history pages (Last.fm)
  nowPlaying: Option<NowPlayingSource>
  top: Option<TopSource>                  // service-native rankings (Spotify, Last.fm)
  libraryRead: Option<LibraryReader>      // playlists, playlistItems, likedTracks, savedAlbums, followedArtists (all Streams)
  libraryWrite: Option<LibraryWriter>     // createPlaylist, addToPlaylist(batch), likeTracks, saveAlbums, followArtists
  catalog: Option<Catalog>                // byIsrc(isrc), search(query) => TrackRef[] with isrc/duration where available
}
```

| Capability | Spotify | Apple Music | YouTube Music | Last.fm | SoundCloud |
|---|---|---|---|---|---|
| Sign-in identity | OAuth | Sign in with Apple | Google OIDC | Web auth | OAuth 2.1 + PKCE |
| History (API) | exact, `after` cursor, last 50 | **approx**, recent ~50, no timestamps | none | exact, full backfill + `from` cursor | none |
| History (file) | extended streaming history | Play Activity CSV | Takeout watch-history | — | — |
| Now playing | yes | no | no | yes (`nowplaying` attr) | no |
| Native top lists | yes (4w/6m/all) | heavy rotation only | no | yes (7d to overall) | no |
| Playlists | read/write (items of non-owned playlists via the legacy `/tracks` alias) | read/write (library playlists; can't remove tracks or delete) | read/write (quota) | none | read/write |
| Liked songs | read/write | read/write (ratings + library) | read/write (`LL`, `videos.rate`) | loved tracks read/write | read/write |
| Saved albums | read/write | read/write (library albums) | not supported | none | liked playlists of type album, read/write |
| Followed artists | read/write | not supported | subscriptions read/write | none | followings read/write |
| Catalog lookup | ISRC + search | ISRC filter + search | search only (100 units) | — | search (ISRC rare) |
| Write batching | 100 per request | 100 per request | 1 per request (50 units) | 1 per request | whole list per `PUT` |

**Specialise where it helps.** The service with the best data wins:
- Top music uses Spotify's and Last.fm's own rankings when the user picks them, which cover listening that predates Spotistats.
- Now playing comes from Spotify, then Last.fm.
- History backfill comes from Last.fm and file imports.
- Transfers use ISRC lookups wherever both ends support them.

### 6.4 Rate limits and quotas (UpstreamLimiter)

One `UpstreamLimiter` Durable Object per service (`idFromName(serviceId)`) holds a token bucket and, for YouTube, a daily unit budget that resets at midnight America/Los_Angeles.

```ts
acquire({ cost: number, priority: 'interactive' | 'sync' | 'bulk' }): { grantedAt } | { retryAfterMs } | { quotaResetsAtMs }
report429(retryAfterMs): void   // all callers back off together
```

Starting limits (tune with real traffic): Spotify 8 rps; Apple 10 rps; Last.fm 4 rps (their terms ask for about 5 rps averaged); SoundCloud 5 rps; YouTube 5 rps with a 10,000 units/day budget, of which `interactive` may use the last 1,000. Costs: `search.list` 100, `playlistItems.insert` 50, `playlists.insert` 50, `videos.rate` 50, `subscriptions.insert` 50, `*.list` 1.

Every service HTTP call goes `limiter.acquire → fetch → on 429 report429 + retry with backoff (max 5)`.

## 7. Transfers, backups, imports

### 7.1 Matching engine (T19, pure)

`src/lib/matching.ts`:

- `normalise(s)`: NFKD and strip diacritics, lowercase, `&`→`and`, remove `feat./ft./with …` from titles (artists come from the artist list), strip "- 2011 Remaster", "(Remastered)", "(Radio Edit)" into **version flags** rather than dropping them silently, then collapse punctuation and whitespace.
- Version flags: `live`, `remix`, `acoustic`, `instrumental`, `karaoke`, `cover`, `sped up`, `slowed`, `remaster`, `edit`, `demo`. A mismatch on any flag except `remaster`/`edit` costs 0.25.
- `score(source, candidate)` = 0.50 × title similarity (token-set Jaro-Winkler) + 0.30 × best primary-artist similarity + 0.15 × duration closeness (1 within 3s, linear to 0 at 30s; 0.5 if either duration is unknown) + 0.05 × album similarity − flag penalties. **ISRC equality ⇒ 1.0.**
- YouTube candidates: prefer channels ending "- Topic" and titles containing "(Official Audio)"; penalise "(Official Video)" variants by 0.05 (both are valid, audio is the closer match).
- Buckets: `confident` ≥ 0.90, `review` 0.70 to 0.90, `missing` < 0.70 (keep the top 5 candidates for review).
- Results are cached in `match_cache` keyed by ISRC, else source id, else normalised key with a 5s duration bucket.

### 7.2 Transfer workflow (T20)

```
create job (POST /api/transfers) ── max 2 active per account, else 409 TooManyActiveJobs
  └─ TransferWorkflow
       step read:<item>:<page>     read source items (service API or archive in R2)
       step match:<n>              50 tracks per step: cache → ISRC → search → score; publish progress
       if any 'review' or 'missing' and !autoAccept:
           status needs_review; waitForEvent('review-submitted', timeout 14 days)
       step write:<target-item>:<n>  idempotent batches (create playlist once; record batch index in step result)
           YouTube: on QuotaExhausted → status waiting_quota, step.sleep until reset, continue
       step finish                 result_json: per item {created url, added, skipped, failed[]}
```

- **Idempotency:** each write batch is its own named step, and Workflows caches step results, so a retry never adds a batch twice. The created playlist ID is the result of the `create` step.
- **Order:** playlist order is preserved; for "liked songs", targets that sort by added-date get tracks in reverse so the final order matches.
- **Cancel:** `POST /api/jobs/:id/cancel` terminates the instance; already-written items stay and are reported.
- **Unsupported target capability** (e.g. saved albums → YouTube): the UI disables that checkbox with an explanation; the API rejects it with `ServiceNotSupported`.

### 7.3 Backups and restore (T21)

- `POST /api/backups { service, include: { playlists, likedTracks, savedAlbums, followedArtists, history } }` starts a `BackupWorkflow`, which streams the library into `backups/<accountId>/<jobId>.json.gz` in R2.
- When it finishes, `GET /api/backups/:jobId/download` streams it with `Content-Disposition: attachment; filename="spotistats-<service>-<yyyy-mm-dd>.json.gz"`. The R2 lifecycle deletes it after 1 day, and the UI says "Download link expires in 24 hours".
- **Restore:** upload an archive (`POST /api/uploads`, max 100 MB, stored at `uploads/<accountId>/<uploadId>`) and start a transfer with `source: { type: 'archive', uploadId }`.

Archive format (`src/api/archive.ts`, Effect Schema, versioned):

```json
{ "format": "spotistats-archive", "version": 1, "createdAt": "…",
  "source": { "service": "spotify", "displayName": "…" },
  "playlists": [{ "name": "…", "description": "…", "public": false, "tracks": [TrackRef & { "addedAt": "…" }] }],
  "likedTracks": [TrackRef & { "addedAt": "…" }],
  "savedAlbums": [AlbumRef], "followedArtists": [ArtistRef],
  "history": [{ "track": TrackRef, "playedAt": "…", "msPlayed": 0, "source": "spotify" }] }
```

### 7.4 History imports (T14, T18)

- **File imports are parsed in the browser.** Spotify zips, Apple CSVs and Takeout JSON can be 100 MB or more, more than a Worker should hold in memory. A Web Worker parser streams the file, normalises it to `HistoryPlay`, and posts batches of 2,000 to `POST /api/imports/:jobId/batches`. The server validates every batch with Effect Schema and calls `UserStore.ingest`.
- Progress comes from the client (bytes read) and the server (rows ingested). Closing the tab pauses a file import; reopening offers "Resume" from the last acknowledged batch, which needs the same file again.
- Formats:
  - Spotify `Streaming_History_Audio_*.json`: `ts` (end time), `ms_played`, `master_metadata_track_name`, `master_metadata_album_artist_name`, `master_metadata_album_album_name`, `spotify_track_uri`. Skip rows with null track names (podcasts) and `ms_played < 30000` (Spotify's own threshold for a stream).
  - Apple `Apple Music Play Activity.csv`: header-driven, because Apple has renamed columns over time. Use `Event Start Timestamp`, `Song Name`, `Container Artist Name` / `Artist Name`, `Play Duration Milliseconds`, `Event Type = PLAY_END`. Unknown layouts fail with a clear "unsupported format" error, never a guess.
  - Takeout `watch-history.json`: keep entries with `header == "YouTube Music"`; the title is `"Watched <title>"`; the artist is `subtitles[0].name` minus the " - Topic" suffix; `time` is the start time; precision `exact`.
  - Spotistats archive (`history`) and generic CSV with a column-mapping step (`title`, `artist`, `album`, `played_at`, `ms_played`).
- **Last.fm backfill** runs server-side (`HistoryImportWorkflow`): `user.getRecentTracks&limit=200&extended=1`, oldest page first, one step per page, through the limiter. It then hands over to incremental sync with `from = last timestamp`.

## 8. Jobs and live progress

- `jobs` in D1 is the source of truth for status and results; it's what you see after closing and reopening the tab.
- `JobHub` (one Durable Object per job ID) holds the latest progress snapshot and fans it out over **hibernating WebSockets** to any open tabs.
- Workflows call `JobHub.publish(event)` (RPC), which updates the snapshot, writes `jobs.progress_json` at most once a second, and broadcasts.
- Client: `GET /api/jobs/:id` for the snapshot, then `GET /api/jobs/:id/live` (WebSocket upgrade, session-checked) for events, falling back to polling every 2s if the socket fails.

Events: `{ type: 'phase', phase }`, `{ type: 'progress', done, total, label }`, `{ type: 'item', item }` (matched track, for the streaming list), `{ type: 'needs_review', counts }`, `{ type: 'quota_wait', resumesAtMs }`, `{ type: 'done', result }`, `{ type: 'failed', error }`.

- Unseen finished jobs (`result_seen = 0`) show a badge on Library and a toast on the next visit.

## 9. Feature flags (Cloudflare Flagship)

`src/server/flags.ts`: an Effect service `Flags` wrapping `env.FLAGS`. It evaluates each flag once per request with context `{ targetingKey: accountId ?? 'anonymous' }`, so Oscar can enable a service for his own account first with a targeting rule.

| Key | Default | Controls |
|---|---|---|
| `service-spotify` | `true` | Sign-in/connect, sync, transfers to and from Spotify |
| `service-apple-music` | `false` | Same for Apple Music |
| `service-youtube-music` | `false` | Same for YouTube |
| `service-lastfm` | `false` | Same for Last.fm |
| `service-soundcloud` | `false` | Same for SoundCloud |
| `feature-transfers` | `false` | Transfer wizard (backups and restore stay available) |
| `feature-public-profiles` | `false` | `/@username`, username claim, sharing |
| `feature-file-imports` | `true` | File history imports |

A disabled service:
- is hidden from sign-in and connect,
- shows as *Planned* on the landing page,
- 404s its auth routes,
- is skipped by cron (sync paused, nothing deleted),
- can't be a transfer source or target.

Its existing plays still count in stats, labelled by source.

The client gets flags through `GET /api/config` (and SSR) as `{ services: { [id]: { enabled, capabilities } }, features: { … } }`.

**Local development and tests:** `FLAGS_OVERRIDE` (JSON text var, dev only) short-circuits evaluation, because miniflare support for Flagship may lag. Tests inject a `Flags` layer.

## 10. Security

- Tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`), with a random 12-byte IV per value, stored as `v1.<iv>.<ciphertext>` base64url. The version prefix allows key rotation.
- `return` paths must be relative and start with a single `/`.
- WebSocket upgrades check the session and that the job belongs to the account.
- Uploads are capped at 100 MB, stored per account and never served back except through authenticated routes.
- Rate limiting by IP for `/api/auth/*/start` and `/api/usernames/*/available`: Workers rate-limit binding, 20/min.
- The admin endpoints (`/api/admin/*`) need `Authorization: Bearer <ADMIN_TOKEN>` and exist only for the migration.

## 11. Public profiles and images

- `GET /@:username`, SSR, public. A redirect-status name returns 301 to the new name; an unknown or private one returns 404 (never reveal that a private profile exists).
- **Public summary** (`UserStore.publicSummary(period)`): display name, avatar (if `show_avatar`), listens, hours, artists count, current and longest streak, top 5 artists, top 5 tracks (title + artist only). Never timestamps, recent plays, now playing, email, linked service account names or per-day data.
- The page response is `Cache-Control: public, max-age=60, s-maxage=300, stale-while-revalidate=3600`, so the page stays nearly live.
- `GET /@:username/og.png?v=<summary_version>`: 1200x630 PNG rendered with `@cf-wasm/og` (Satori + resvg). Fonts are Schibsted Grotesk and JetBrains Mono TTF files bundled as assets. Response is `Cache-Control: public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800, immutable` when `v` matches the current summary; otherwise 302 to the current `v`.
- `summary_version` is a hash of the rendered summary, recomputed when the profile page is served, at most hourly.
- `GET /og.png`: the site default card, same template with site copy, cached for a year with a build hash in the URL.
- `GET /api/me/card.png`: the same card for the signed-in user even if their profile is private. Private, `no-store`, used by "Download card".
- **Sharing:** the Web Share API with URL and title on supporting devices; otherwise a menu with Copy link, X, Bluesky, Threads, Facebook, Reddit, WhatsApp, Email and Download image.
- **Username rules** (`src/lib/usernames.ts`):
  - Format: `^[a-z0-9](?:[a-z0-9._]{1,18})[a-z0-9]$`, no `..`, `__` or `._` runs.
  - Blocked names: everything in `src/lib/reservedUsernames.ts` (routes, system words, staff/impersonation words, service brands, `spotistats`).
  - Blocked patterns: names **containing** `admin`, `support`, `official`, `staff`, `moderator`, `spotistats`, `security`, `verify`, `billing`, `help` or a service brand.
  - Profanity, via the `obscenity` package (handles leetspeak).
  - Renames: at most once every 7 days; the old name becomes `redirect` for 30 days.
  - Account deletion: the name becomes `held` for 30 days.

## 12. API surface (new contract in `src/api`)

```
GET    /api/config
GET    /api/session                       POST /api/session/logout
GET    /api/auth/:service/start           GET|POST /api/auth/:service/callback
GET    /api/apple/developer-token         POST /api/connections/apple-music/music-token
GET    /api/connections                   PATCH /api/connections/:id { historySync }
POST   /api/connections/:id/sync          (manual refresh, once per minute)
DELETE /api/connections/:id?deleteHistory=true|false
GET    /api/stats/insights?range=7d|30d|6m|1y|all|custom&from=&to=
GET    /api/stats/weeks?cursor=           GET /api/stats/weeks/:weekStart
GET    /api/stats/top/:kind?range=&source=history|spotify|lastfm
GET    /api/stats/recent                  GET /api/now-playing
GET    /api/stats/export.json             GET /api/stats/export.csv
POST   /api/uploads                       (multipart, archive files for restore)
POST   /api/imports                       { kind } -> job
POST   /api/imports/:jobId/batches        POST /api/imports/:jobId/complete
POST   /api/imports/lastfm/backfill
POST   /api/backups                       GET /api/backups/:jobId/download
POST   /api/transfers                     GET /api/transfers/sources?service=
GET    /api/catalog/search?service=&q=
GET    /api/jobs                          GET /api/jobs/:id     GET /api/jobs/:id/items?status=&cursor=
GET    /api/jobs/:id/live (WebSocket)     POST /api/jobs/:id/review     POST /api/jobs/:id/cancel
GET    /api/profile                       PUT /api/profile
POST   /api/profile/username              GET /api/usernames/:name/available
GET    /api/me/card.png
POST   /api/account/merge                 DELETE /api/account
POST   /api/admin/migrations/legacy       GET /api/admin/migrations/legacy/:id
Public: GET /@:username   GET /@:username/og.png   GET /og.png
```

Removed: every `discovery*` endpoint and the `/api/account/stats/*` paths (replaced by `/api/stats/*`).

## 13. Frontend structure

```
src/styles/tokens.css           design tokens (T25)
src/ui/                         primitives: Button, Tile, Card, Segmented, Delta, Sparkline, Bars, Avatar, ServiceIcon, Skeleton, ProgressBar, Sheet
src/components/                 composed pieces: NowPlayingCard, KpiTiles, DailyChart, HourChart, TopTracksTable, TopArtistsList, JobProgress, MatchReviewRow, ShareMenu
src/layout/AppShell.tsx         top bar (desktop), tab bar + mini player (mobile)
src/pages/                      Landing, SignIn, Overview, Top, Library, TransferNew, Job, Settings, PublicProfile, Story, Privacy, Security, Terms, NotFound
src/client/                     api client (Effect HttpApiClient), session, jobs (WebSocket), imports (Web Worker parsers)
```

Routes and redirects:

| Old | New |
|---|---|
| `/` (signed in) | Overview; signed out → Landing (SSR knows from the cookie) |
| `/favourites/tracks`, `/favourites/albums` | `/top/tracks`, `/top/albums` (301) |
| `/export` | `/library` (301) |
| `/account` | `/settings` (301) |
| `/discover` | `/` (301) |
| `/login` | `/signin` (301) |

New routes: `/signin`, `/top/:kind`, `/library`, `/library/transfer`, `/library/jobs/:id`, `/settings`, `/settings/profile`, `/settings/connections`, `/settings/data`, `/@:username`, `/terms`.

`src/lib/routes.ts` stays the single list of real paths (dynamic routes matched by pattern), so SEO and 404 logic keep working.