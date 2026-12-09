import { DurableObject } from "cloudflare:workers";

import type {
  ListeningInsights,
  PublicSummary,
  PublicSummaryPeriod,
  TopPage,
  WeeklyHistory,
  WeeklyInsights,
} from "~/api";

import type { Env } from "../env";
import type { PlaySource } from "../services/model";
import { deleteSource, type DeleteSourceResult } from "./delete";
import { ingestPlays, type IngestBatch, type IngestResult } from "./ingest";
import {
  counts,
  exportPlays,
  isDeleted,
  markDeleted,
  readMeta,
  recent,
  setTimezone,
  writeMeta,
  type Counts,
  type ExportOptions,
  type ExportPage,
  type RecentPlay,
} from "./query";
import { migrate } from "./schema";
import { sqlStorage, type Sql } from "./sql";
import {
  insights,
  publicSummary,
  top,
  weeklyHistory,
  weeklyInsights,
  type StatsQuery,
  type TopQuery,
  type WeeklyHistoryQuery,
} from "./stats";

/**
 * One account's listening history, in its own SQLite database.
 *
 * Callers reach it over RPC (`env.USER_STORE.get(idFromName(accountId))`), so
 * the methods are plain synchronous values rather than Effect programs. The
 * SQL itself lives in the modules beside this file, which the tests run on
 * `node:sqlite` exactly as the Durable Object runs them here.
 */
export class UserStore extends DurableObject<Env> {
  private readonly sql: Sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    this.sql = sqlStorage(ctx.storage);

    // Migrate before any request can touch the tables; blockConcurrencyWhile
    // keeps every RPC queued until this finishes.
    void ctx.blockConcurrencyWhile(async () => {
      migrate(this.sql);
    });
  }

  /**
   * Records which account this store belongs to.
   *
   * The Durable Object's id is derived from the account id, but the id itself
   * is opaque, so the operator-facing metadata (and the legacy migration)
   * needs the readable value written once. Safe to repeat.
   */
  init(accountId: string): void {
    if (isDeleted(this.sql)) return;

    this.sql.exec(
      "insert into meta (key, value) values ('account_id', ?) on conflict(key) do nothing",
      accountId,
    );
  }

  /** Ingests one batch, deduping across sources as ARCHITECTURE §4 describes. */
  ingest(batch: IngestBatch): IngestResult {
    return ingestPlays(this.sql, batch);
  }

  /** Deletes one source's plays and promotes what they shadowed. */
  deleteSource(source: PlaySource): DeleteSourceResult {
    return deleteSource(this.sql, source);
  }

  /**
   * Wipes every play and track, then leaves a tombstone.
   *
   * The wipe and the tombstone are one critical section: a sync that was in
   * flight when the account was deleted must not write between them and
   * resurrect the history. Deleting the Durable Object's storage removes the
   * schema too, so the migration runs again before the tombstone (which lives
   * in `meta`) is written. `deleteAllHistory` is deliberately not called:
   * `storage.deleteAll` already removes every table and row.
   */
  async deleteAll(): Promise<void> {
    const at = Date.now();

    await this.ctx.blockConcurrencyWhile(async () => {
      await this.ctx.storage.deleteAll();
      migrate(this.sql);
      markDeleted(this.sql, at);
    });
  }

  exportPlays(
    cursor: number | null,
    limit: number,
    options: ExportOptions = {},
  ): ExportPage {
    return exportPlays(this.sql, cursor, limit, options);
  }

  counts(): Counts {
    return counts(this.sql);
  }

  recent(limit: number): readonly RecentPlay[] {
    return recent(this.sql, limit);
  }

  /** The account's IANA zone, stored where the stats queries read it. */
  timezone(): string | null {
    return readMeta(this.sql, "timezone");
  }

  setTimezone(timezone: string): void {
    if (isDeleted(this.sql)) return;

    setTimezone(this.sql, timezone);
  }

  /**
   * Records that the legacy D1 history has been copied here (T37).
   *
   * The cutover's contract check (T41) reads this through the admin report:
   * an account whose store does not carry the timestamp was never migrated,
   * which is the one state the drop-legacy migration must not accept.
   */
  markLegacyMigrated(at: number): void {
    if (isDeleted(this.sql)) return;

    writeMeta(this.sql, "legacy_migrated_at", String(at));
  }

  legacyMigratedAt(): number | null {
    const value = readMeta(this.sql, "legacy_migrated_at");

    return value === null ? null : Number(value);
  }

  /*
   * Stats reads (ARCHITECTURE §4 → RPC surface). The zone comes from `meta`,
   * so a caller never passes a UTC offset and every read agrees on local time.
   */

  insights(query: StatsQuery): ListeningInsights {
    return insights(this.sql, this.zone(), query);
  }

  weeklyHistory(query: WeeklyHistoryQuery): WeeklyHistory {
    return weeklyHistory(this.sql, this.zone(), query);
  }

  weeklyInsights(weekStart: string): WeeklyInsights | null {
    return weeklyInsights(this.sql, this.zone(), weekStart);
  }

  top(query: TopQuery): TopPage {
    return top(this.sql, this.zone(), query);
  }

  publicSummary(period: PublicSummaryPeriod): PublicSummary {
    return publicSummary(this.sql, this.zone(), period);
  }

  /** Falls back to UTC until sign-in records the browser's zone. */
  private zone(): string {
    return this.timezone() ?? "UTC";
  }
}
