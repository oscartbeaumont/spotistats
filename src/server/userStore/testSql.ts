import { DatabaseSync } from "node:sqlite";

import { migrate } from "./schema";
import { SqliteSql, type Sql } from "./sql";

/** An in-memory store migrated exactly as the Durable Object migrates itself. */
export interface TestStore {
  readonly database: DatabaseSync;
  readonly sql: Sql;
  readonly close: () => void;
}

export const openStore = (): TestStore => {
  const database = new DatabaseSync(":memory:");
  const sql = new SqliteSql(database);

  migrate(sql);

  return { database, sql, close: () => database.close() };
};
