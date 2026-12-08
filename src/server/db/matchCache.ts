import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import type { UpstreamError } from "~/api";

import { databaseError, firstRow } from "./error";

/**
 * The matching engine's cache (ARCHITECTURE §7.1).
 *
 * A key is an ISRC when both ends have one, else the source service's own id,
 * else a normalised artist/title/duration bucket. Caching by target service
 * keeps a rematch after a transfer rerun free of upstream calls.
 */
export interface MatchCacheEntry {
  readonly sourceKey: string;
  readonly targetService: string;
  readonly targetId: string;
  readonly confidence: number;
  readonly updatedAt: number;
}

/**
 * How long an answer may be reused, where the upstream sets a limit.
 *
 * YouTube's API terms (issue #120) allow stored API data for 30 days, so a
 * video id older than that is not a fact any more: the upload may have been
 * removed or replaced, and keeping it longer is not permitted. A stale row
 * reads as a miss, which makes the matcher look the track up again and
 * overwrite it with a fresh answer.
 */
export const youtubeMatchCacheMaxAgeMs = 30 * 24 * 60 * 60 * 1000;

const maxAgeMs = (targetService: string): number | null =>
  targetService === "youtube-music" ? youtubeMatchCacheMaxAgeMs : null;

export interface MatchCacheReadOptions {
  /**
   * The reader's clock. The matcher passes its own so a test with an injected
   * clock sees the same age the matcher would in production.
   */
  readonly now?: number;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const get = (
    sourceKey: string,
    targetService: string,
    options: MatchCacheReadOptions = {},
  ) =>
    sql<MatchCacheEntry>`
      SELECT
        source_key AS sourceKey,
        target_service AS targetService,
        target_id AS targetId,
        confidence,
        updated_at AS updatedAt
      FROM match_cache
      WHERE source_key = ${sourceKey} AND target_service = ${targetService}
      LIMIT 1
    `.pipe(
      Effect.mapError(databaseError("Failed to read the match cache")),
      Effect.flatMap((rows): Effect.Effect<MatchCacheEntry | null, UpstreamError> => {
        const entry = rows[0] ?? null;
        const maxAge = maxAgeMs(targetService);

        if (entry === null || maxAge === null) return Effect.succeed(entry);

        const nowMs = options.now ?? Date.now();

        if (entry.updatedAt > nowMs - maxAge) return Effect.succeed(entry);

        // A stale answer is deleted, not merely ignored: the retention limit
        // is on storing the data, so leaving the row in place would break it
        // for an account that never matches the same track again.
        return sql`
          DELETE FROM match_cache
          WHERE source_key = ${sourceKey} AND target_service = ${targetService}
        `.pipe(
          Effect.mapError(
            databaseError("Failed to expire the match cache entry"),
          ),
          Effect.as(null),
        );
      }),
    );

  const put = (entry: MatchCacheEntry) =>
    sql<MatchCacheEntry>`
      INSERT INTO match_cache (source_key, target_service, target_id, confidence, updated_at)
      VALUES (${entry.sourceKey}, ${entry.targetService}, ${entry.targetId}, ${entry.confidence}, ${entry.updatedAt})
      ON CONFLICT (source_key, target_service) DO UPDATE SET
        target_id = excluded.target_id,
        confidence = excluded.confidence,
        updated_at = excluded.updated_at
      RETURNING
        source_key AS sourceKey,
        target_service AS targetService,
        target_id AS targetId,
        confidence,
        updated_at AS updatedAt
    `.pipe(
      Effect.mapError(databaseError("Failed to store the match cache entry")),
      Effect.flatMap(
        firstRow<MatchCacheEntry>("Failed to store the match cache entry"),
      ),
    );

  return { get, put };
});

export interface MatchCacheService {
  readonly get: (
    sourceKey: string,
    targetService: string,
    options?: MatchCacheReadOptions,
  ) => Effect.Effect<MatchCacheEntry | null, UpstreamError>;
  readonly put: (
    entry: MatchCacheEntry,
  ) => Effect.Effect<MatchCacheEntry, UpstreamError>;
}

export class MatchCache extends Context.Service<MatchCache, MatchCacheService>()(
  "spotistats/db/MatchCache",
) {
  static readonly make = make;
  static readonly layer = Layer.effect(this, this.make);
}
