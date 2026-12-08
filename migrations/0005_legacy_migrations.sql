-- The cutover coordinator's own record (T37).
--
-- Workflows keep their step history inside the platform, which the admin
-- endpoint cannot query, and a `jobs` row needs an owning account while the
-- run starts before any account exists. This table holds one row per run:
-- the counters the cutover runbook watches and the final per-user report.
-- T41 drops it with the rest of the migration.

create table legacy_migrations (
  id text primary key,                 -- ULID
  status text not null,                -- 'running' | 'succeeded' | 'failed'
  users_total integer not null default 0,
  users_done integer not null default 0,
  users_failed integer not null default 0,
  report_json text,
  error text,
  created_at integer not null,
  updated_at integer not null,
  finished_at integer
);
