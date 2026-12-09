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
import type { PlaySource, ServiceId } from "../services/model";
import {
  artistImages as queryArtistImages,
  rememberArtistImages as writeArtistImages,
  type ArtistImageSource,
  type ArtistImageUpdate,
} from "./artistImages";
import {
  deleteAllHistory,
  deleteSource,
  type DeleteSourceResult,
} from "./delete";
import { ingestPlays, type IngestBatch, type IngestResult } from "./ingest";
import {
  counts,
  exportPlays,
  isDeleted,
  markDeleted,
  readMeta,
  recent,
  setTimezone,
  storedTrackLinks as queryStoredTrackLinks,
  type Counts,
  type ExportOptions,
  type ExportPage,
  type RecentPlay,
  type StoredTrackLinks,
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
   * is opaque, so the operator-facing metadata needs the readable value
   * written once. Safe to repeat.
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

  /**
   * Clears every play and track but keeps the store's schema, timezone and
   * account id, so syncing can continue into an empty history. Unlike
   * `deleteAll`, this sets no tombstone and does not touch Durable Object
   * storage.
   */
  clearHistory(): void {
    if (isDeleted(this.sql)) return;

    deleteAllHistory(this.sql);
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

  /**
   * Looks a provider id up in the account's cross-reference.
   *
   * A transfer uses this to reuse a recording's canonical ISRC and any already
   * linked target id, even when the source playlist itself has neither.
   */
  storedTrackLinks(
    service: ServiceId,
    externalId: string,
  ): StoredTrackLinks | null {
    return queryStoredTrackLinks(this.sql, service, externalId);
  }

  /**
   * Stored artist refs for a set of display names, with any cached portrait.
   *
   * Bounded to one page's artists; a caller asks only for the rows it will
   * show, so a large library never has to fit in one RPC.
   */
  artistImages(names: readonly string[]): readonly ArtistImageSource[] {
    return queryArtistImages(this.sql, names);
  }

  /** Fills missing portraits on rows the store already knows; never inserts. */
  rememberArtistImages(images: readonly ArtistImageUpdate[]): void {
    if (isDeleted(this.sql)) return;

    writeArtistImages(this.sql, images);
  }

  /** The account's IANA zone, stored where the stats queries read it. */
  timezone(): string | null {
    return readMeta(this.sql, "timezone");
  }

  setTimezone(timezone: string): void {
    if (isDeleted(this.sql)) return;

    setTimezone(this.sql, timezone);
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
