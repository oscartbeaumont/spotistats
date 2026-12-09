import type { Sql } from "./sql";

/**
 * Versioned migrations for one account's SQLite database.
 *
 * A Durable Object has no migration runner like D1's: this module keeps the
 * applied version in `meta` and runs each newer migration inside one
 * transaction. v1 is the schema in ARCHITECTURE §4 exactly.
 */
export interface Migration {
  readonly version: number;
  readonly statements: readonly string[];
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    statements: [
      // `meta` itself is the runner's, so it is created before the version is read.
      `create table tracks (
        id integer primary key,
        norm_key text not null unique,
        title text not null,
        artists text not null,
        album text,
        duration_ms integer,
        isrc text,
        image_url text
      )`,
      "create index idx_tracks_isrc on tracks(isrc)",
      `create table track_sources (
        track_id integer not null references tracks(id),
        service text not null,
        external_id text not null,
        url text,
        primary key (service, external_id)
      )`,
      "create index idx_track_sources_track on track_sources(track_id)",
      `create table track_artists (
        track_id integer not null references tracks(id),
        position integer not null,
        name text not null,
        primary key (track_id, position)
      )`,
      "create index idx_track_artists_name on track_artists(name)",
      `create table plays (
        id integer primary key,
        track_id integer not null references tracks(id),
        played_at_ms integer not null,
        ms_played integer,
        source text not null,
        source_play_id text not null,
        precision text not null default 'exact',
        duplicate_of integer references plays(id),
        context text,
        unique (source, source_play_id)
      )`,
      "create index idx_plays_time on plays(played_at_ms) where duplicate_of is null",
      "create index idx_plays_track on plays(track_id) where duplicate_of is null",
      // Dedupe, promotion and source deletion all look plays up by the
      // canonical they shadow; without this every such query scans the table.
      "create index idx_plays_duplicate on plays(duplicate_of) where duplicate_of is not null",
    ],
  },
  {
    version: 2,
    statements: [
      // One row per artist as a provider identifies it. Tracks keep their
      // display names in track_artists; this table is the cross-reference that
      // lets a stats row link straight to the artist instead of searching.
      `create table artist_sources (
        name text not null,
        service text not null,
        external_id text not null,
        url text,
        image_url text,
        musicbrainz_id text,
        primary key (service, external_id)
      )`,
      "create index idx_artist_sources_name on artist_sources(name)",
    ],
  },
];

const schemaVersionKey = "schema_version";

const readVersion = (sql: Sql): number => {
  const [row] = sql.exec<{ value: string }>(
    "select value from meta where key = ?",
    schemaVersionKey,
  );

  return row === undefined ? 0 : Number(row.value);
};

const writeVersion = (sql: Sql, version: number): void => {
  sql.exec(
    `insert into meta (key, value) values (?, ?)
     on conflict(key) do update set value = excluded.value`,
    schemaVersionKey,
    String(version),
  );
};

/**
 * Brings the database up to the latest version, returning the version applied.
 *
 * Safe to call on every construction: it reads `meta.schema_version` first and
 * only runs the migrations above it.
 */
export const migrate = (sql: Sql): number =>
  sql.transaction(() => {
    sql.exec("create table if not exists meta (key text primary key, value text not null)");

    let version = readVersion(sql);

    for (const migration of migrations) {
      if (migration.version <= version) continue;

      for (const statement of migration.statements) sql.exec(statement);

      version = migration.version;
      writeVersion(sql, version);
    }

    return version;
  });

/** The version a fully migrated store reports. */
export const latestVersion =
  migrations.at(-1)?.version ?? 0;
