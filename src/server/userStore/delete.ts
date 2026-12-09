import type { PlaySource } from "../services/model";
import { isDeleted } from "./query";
import type { Sql } from "./sql";

/**
 * Removing history without leaving the store inconsistent.
 *
 * Disconnecting a service can either keep or delete that source's plays
 * (PLAN.md → Disconnecting). Deleting them must not lose listens another
 * source also reported, so the duplicates they shadowed are promoted first.
 */

type IdRow = {
  id: number;
};

/** Deletes tracks nothing plays any more, and the children that reference them. */
const deleteOrphanTracks = (sql: Sql): void => {
  const orphans = "select id from tracks where id not in (select track_id from plays)";

  sql.exec(`delete from track_artists where track_id in (${orphans})`);
  sql.exec(`delete from track_sources where track_id in (${orphans})`);
  sql.exec(`delete from tracks where id in (${orphans})`);
};

/** How many rows a source deletion removed. */
export interface DeleteSourceResult {
  readonly deleted: number;
}

/**
 * Deletes one source's plays, reporting how many rows were removed.
 *
 * A canonical play from the deleted source may have been the row a duplicate
 * from another source pointed at. The earliest surviving duplicate of each such
 * play becomes canonical, so the listen stays in stats exactly once.
 *
 * A deleted store has nothing to disconnect; writing to it is refused like any
 * other write after the tombstone is set.
 */
export const deleteSource = (sql: Sql, source: PlaySource): DeleteSourceResult => {
  if (isDeleted(sql)) return { deleted: 0 };

  return sql.transaction(() => {
    const shadowed = sql.exec<IdRow>(
      `select distinct duplicate_of as id
       from plays
       where duplicate_of is not null
         and duplicate_of in (select id from plays where source = ?)`,
      source,
    );

    for (const canonical of shadowed) {
      const promoted = sql.exec<IdRow>(
        `select id
         from plays
         where duplicate_of = ? and source <> ?
         order by played_at_ms asc, id asc
         limit 1`,
        canonical.id,
        source,
      )[0];

      if (promoted !== undefined) {
        // Keep the remaining reports attached to the new canonical, then let
        // the promoted row count as a listen itself.
        sql.exec(
          "update plays set duplicate_of = ? where duplicate_of = ? and id <> ?",
          promoted.id,
          canonical.id,
          promoted.id,
        );
        sql.exec("update plays set duplicate_of = null where id = ?", promoted.id);
      }
    }

    const deleted = sql.exec<IdRow>(
      "delete from plays where source = ? returning id",
      source,
    ).length;

    deleteOrphanTracks(sql);

    return { deleted };
  });
};

/**
 * Deletes all history but keeps the store's metadata (timezone, schema
 * version). `UserStore.deleteAll` additionally wipes the Durable Object's
 * storage and re-runs the migration.
 */
export const deleteAllHistory = (sql: Sql): void =>
  sql.transaction(() => {
    sql.exec("delete from plays");
    sql.exec("delete from track_sources");
    sql.exec("delete from track_artists");
    sql.exec("delete from tracks");
    sql.exec("delete from artist_sources");
  });
