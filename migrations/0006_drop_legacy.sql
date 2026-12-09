-- The rebuild is live and the T37 cutover has moved every legacy user into
-- accounts and their per-user UserStore (ARCHITECTURE §3, §4). The old Spotify
-- tables are no longer read or written, and keeping them would leave personal
-- listening history in the global database forever.
--
-- The old indexes belong to these tables, so SQLite drops them with the table;
-- there is nothing left to drop separately. `legacy_migrations` was the
-- cutover coordinator's own record, so it goes with the machinery that wrote it.

drop table if exists spotify_listens;
drop table if exists spotify_tracks;
drop table if exists spotify_sync_state;
drop table if exists spotify_tokens;
drop table if exists spotify_tracking_users;
drop table if exists legacy_migrations;
