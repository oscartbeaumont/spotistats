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

const make = Effect.gen(function* () {
  const sql = yield* SqlClient;

  const get = (sourceKey: string, targetService: string) =>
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
      Effect.map((rows): MatchCacheEntry | null => rows[0] ?? null),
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
