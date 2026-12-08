import { Schema } from "effect";

import type {
  JobItem,
  JobItemInput,
  JobItemStatus,
  JobJson,
} from "~/api/jobs";

import type { Sql } from "../userStore/sql";

/**
 * The per-item rows of one job, in the JobHub's own SQLite.
 *
 * A transfer can match tens of thousands of tracks. Keeping them in the
 * Durable Object rather than in D1 means the review list pages through them
 * next to the data, and the job row in D1 stays small. The SQL is written
 * against the shared `Sql` surface so the tests run it on `node:sqlite`.
 */

/** A row to write; the database assigns `id`, so it is absent here. */
export type NewJobItem = JobItemInput;

export interface JobItemsQuery {
  readonly status: JobItemStatus | null;
  /** Exclusive: the last row id of the previous page. */
  readonly cursor: number | null;
  readonly limit: number;
  /**
   * Page direction. Oldest first is the reading and review order; newest first
   * is what the job page shows while matches stream in, so a reload can show
   * the most recent rows without reading every page before them.
   */
  readonly order?: "asc" | "desc";
}

export interface JobItemsPage {
  readonly items: readonly JobItem[];
  readonly nextCursor: number | null;
  readonly total: number;
}

export const jobItemsSchema = [
  `create table if not exists job_items (
    id integer primary key autoincrement,
    item_key text not null unique,
    status text not null,
    source_json text not null,
    chosen_json text,
    candidates_json text not null default '[]'
  )`,
  "create index if not exists idx_job_items_status on job_items(status, id)",
] as const;

/** Creates the table on every construction; SQLite makes that a no-op. */
export const migrateJobItems = (sql: Sql): void => {
  for (const statement of jobItemsSchema) sql.exec(statement);
};

const encode = (value: JobJson | readonly JobJson[]): string =>
  JSON.stringify(value);

const decode = (text: string): JobJson =>
  Schema.decodeUnknownSync(Schema.Json)(JSON.parse(text));

const decodeCandidates = (text: string): readonly JobJson[] =>
  Schema.decodeUnknownSync(Schema.Array(Schema.Json))(JSON.parse(text));

/** A type alias, so it satisfies the `Sql` row's index signature. */
type ItemRow = {
  id: number;
  itemKey: string;
  status: string;
  sourceJson: string;
  chosenJson: string | null;
  candidatesJson: string;
};

const toItem = (row: ItemRow): JobItem => ({
  id: row.id,
  itemKey: row.itemKey,
  status: row.status as JobItemStatus,
  source: decode(row.sourceJson),
  chosen: row.chosenJson === null ? null : decode(row.chosenJson),
  candidates: decodeCandidates(row.candidatesJson),
});

/**
 * Writes a batch of items, keyed by `itemKey`.
 *
 * Workflows retry steps, so the write is an upsert: a replay updates the row
 * in place and keeps its id, which keeps an open review list's cursor stable.
 * The whole batch runs in one transaction, so a page appears all at once.
 */
export const readItemByKey = (
  sql: Sql,
  itemKey: string,
): JobItem | null => {
  const rows = sql.exec<ItemRow>(
    `select id, item_key as itemKey, status,
      source_json as sourceJson, chosen_json as chosenJson,
      candidates_json as candidatesJson
     from job_items
     where item_key = ?
     limit 1`,
    itemKey,
  );
  const row = rows[0];

  return row === undefined ? null : toItem(row);
};

export const putItems = (
  sql: Sql,
  items: readonly NewJobItem[],
): number =>
  sql.transaction(() => {
    for (const item of items) {
      sql.exec(
        `insert into job_items
          (item_key, status, source_json, chosen_json, candidates_json)
         values (?, ?, ?, ?, ?)
         on conflict(item_key) do update set
           status = excluded.status,
           source_json = excluded.source_json,
           chosen_json = excluded.chosen_json,
           candidates_json = excluded.candidates_json`,
        item.itemKey,
        item.status,
        encode(item.source),
        item.chosen === null ? null : encode(item.chosen),
        encode(item.candidates),
      );
    }

    return items.length;
  });

/**
 * One page of items, oldest first unless `order` says otherwise, filtered
 * to a status when one is given.
 *
 * `limit + 1` is read so the caller is told whether another page exists
 * without a second query. The total is the filtered count, which lets the
 * review screen say "312 of 4,100 need review" without loading them.
 */
export const readItems = (sql: Sql, query: JobItemsQuery): JobItemsPage => {
  const limit = Math.max(1, Math.min(500, Math.floor(query.limit)));
  const cursor = query.cursor;
  const status = query.status;
  const descending = query.order === "desc";
  const direction = descending ? "id < ?" : "id > ?";
  const order = descending ? "desc" : "asc";
  const startValues: number[] = cursor === null ? [] : [cursor];
  const after = cursor === null ? "" : ` and ${direction}`;

  const rows =
    status === null
      ? sql.exec<ItemRow>(
          `select id, item_key as itemKey, status,
            source_json as sourceJson, chosen_json as chosenJson,
            candidates_json as candidatesJson
           from job_items
           where 1 = 1${after}
           order by id ${order}
           limit ?`,
          ...startValues,
          limit + 1,
        )
      : sql.exec<ItemRow>(
          `select id, item_key as itemKey, status,
            source_json as sourceJson, chosen_json as chosenJson,
            candidates_json as candidatesJson
           from job_items
           where status = ?${after}
           order by id ${order}
           limit ?`,
          status,
          ...startValues,
          limit + 1,
        );

  const page = rows.slice(0, limit);
  const last = page.at(-1);

  const totalRows =
    status === null
      ? sql.exec<{ count: number }>("select count(*) as count from job_items")
      : sql.exec<{ count: number }>(
          "select count(*) as count from job_items where status = ?",
          status,
        );

  return {
    items: page.map(toItem),
    nextCursor: rows.length > limit && last !== undefined ? last.id : null,
    total: totalRows[0]?.count ?? 0,
  };
};
