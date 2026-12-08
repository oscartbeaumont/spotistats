import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";

/**
 * The SQL surface the UserStore's pure modules use.
 *
 * The Durable Object's `ctx.storage.sql` and `node:sqlite` in tests differ
 * only in how they return rows, so the schema, ingest and delete logic is
 * written once against this interface and exercised on both.
 */
export type SqlValue = ArrayBuffer | string | number | null;

export interface Sql {
  exec<Row extends Record<string, SqlValue>>(
    query: string,
    ...params: readonly SqlValue[]
  ): readonly Row[];

  /** Runs `run` atomically; a throw rolls the whole closure back. */
  transaction<A>(run: () => A): A;
}

/**
 * Applies a caller's row contract to a driver's records.
 *
 * SQLite only knows scalar columns, so every typed read is a deliberate cast.
 * Keeping it in one function means the rest of the store compiles against the
 * checked types rather than repeating unsafe assertions.
 */
export const asRows = <Row>(values: readonly unknown[]): readonly Row[] =>
  values as readonly Row[];

/** The Durable Object adapter: synchronous SQLite in the object's storage. */
class DurableObjectSql implements Sql {
  constructor(private readonly storage: DurableObjectStorage) {}

  exec<Row extends Record<string, SqlValue>>(
    query: string,
    ...params: readonly SqlValue[]
  ): readonly Row[] {
    return asRows<Row>(this.storage.sql.exec(query, ...params).toArray());
  }

  transaction<A>(run: () => A): A {
    return this.storage.transactionSync(run);
  }
}

/** Wraps a Durable Object's storage as the shared `Sql` interface. */
export const sqlStorage = (storage: DurableObjectStorage): Sql =>
  new DurableObjectSql(storage);

/**
 * The test adapter over `node:sqlite`.
 *
 * Statements are cached because ingest runs a handful of shapes hundreds of
 * thousands of times in the benchmark, and recompiling each one dominates the
 * run otherwise.
 */
export class SqliteSql implements Sql {
  private readonly statements = new Map<string, StatementSync>();

  constructor(private readonly database: DatabaseSync) {}

  exec<Row extends Record<string, SqlValue>>(
    query: string,
    ...params: readonly SqlValue[]
  ): readonly Row[] {
    return asRows<Row>(this.statement(query).all(...(params as SQLInputValue[])));
  }

  transaction<A>(run: () => A): A {
    this.database.exec("begin");

    try {
      const result = run();
      this.database.exec("commit");
      return result;
    } catch (error) {
      this.database.exec("rollback");
      throw error;
    }
  }

  private statement(query: string): StatementSync {
    const cached = this.statements.get(query);

    if (cached !== undefined) return cached;

    const statement = this.database.prepare(query);
    this.statements.set(query, statement);
    return statement;
  }
}
