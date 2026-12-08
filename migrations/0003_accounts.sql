-- Global, cross-account data (ARCHITECTURE §3). Per-account plays live in
-- the UserStore Durable Object (§4); nothing here is a raw upstream payload.
-- The legacy spotify_* tables stay untouched until T41.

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
  nonce_hash text,                     -- sha256 of the browser's ss_oauth nonce
  tz text,                             -- browser timezone for a new account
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
