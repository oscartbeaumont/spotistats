import { Context, Effect, Layer, Option, Stream } from "effect";

import type { UpstreamError } from "~/api";

import {
  bucket,
  type MatchBucket,
  type MatchSubject,
  normalise,
  normaliseIsrc,
  rankCandidates,
  type ScoredCandidate,
  score,
} from "~/lib/matching";

import { MatchCache } from "../db/matchCache";
import { ServiceNotSupported, type ServiceError } from "../services/errors";
import type { Catalog, ServiceConnection } from "../services/MusicService";
import type { ServiceId, TrackRef } from "../services/model";
import { MusicServices } from "../services/registry";

/**
 * Putting a track from one service into another (ARCHITECTURE §7.1).
 *
 * The matching rules are pure and live in `~/lib/matching`; this service is
 * the part that spends quota: it reads the cache, asks the target catalog for
 * an ISRC, searches by artist and title (then by title alone), scores what
 * comes back and writes a confident answer back to `match_cache`.
 *
 * A transfer of a few thousand tracks must not ask the upstream the same
 * question twice, which is why the cache is consulted before any call and why
 * a second query only runs when the first did not produce a confident match.
 */

/** The target of a match: a service and the connection that may search it. */
export interface MatchTarget {
  readonly service: ServiceId;
  /** The signed-in user's token for `service`, already refreshed. */
  readonly connection: ServiceConnection;
}

/** One candidate the caller may offer the user in a review step. */
export interface MatchOption {
  readonly track: TrackRef;
  readonly score: number;
}

export interface MatchResult {
  readonly status: MatchBucket;
  /** The best candidate's score; `0` when the catalog found nothing. */
  readonly confidence: number;
  readonly best: TrackRef | null;
  /** At most `reviewLimit` candidates, best first, for a review UI. */
  readonly candidates: ReadonlyArray<MatchOption>;
  /** The key the answer would be (or was) cached under. */
  readonly sourceKey: string;
  /** Whether this answer came from `match_cache` rather than the catalog. */
  readonly cached: boolean;
}

export interface MatcherService {
  readonly match: (
    track: TrackRef,
    target: MatchTarget,
  ) => Effect.Effect<MatchResult, ServiceError | UpstreamError>;
}

export interface MatcherOptions {
  /** Injected in tests so cache writes are deterministic. */
  readonly now?: () => number;
  /**
   * How many candidates a review is offered. ARCHITECTURE §7.1 fixes this at
   * five; the option exists so a test can prove the list is trimmed.
   */
  readonly reviewLimit?: number;
  /** Results requested per catalog query. */
  readonly searchLimit?: number;
}

/**
 * How many candidates are offered. The spec fixes this at five and the review
 * endpoint accepts a candidate id from this list, so it is part of the
 * contract rather than a tuning knob.
 */
const defaultReviewLimit = 5;

/** Enough results for the title-only query to recover from a bad artist tag. */
const defaultSearchLimit = 10;

/**
 * The cache key for a source track.
 *
 * An ISRC names the recording, so it is the best key and survives a changed
 * title. Otherwise the source service's own id identifies the track within
 * that service. The normalised artist/title key with a five-second duration
 * bucket is the last resort for a track with no id at all, such as a row a
 * file import could not give an upstream id.
 */
export const matchCacheKey = (track: TrackRef): string => {
  const isrc = normaliseIsrc(track.isrc);

  if (isrc !== null) return `isrc:${isrc}`;

  const id = track.id.trim();

  if (id !== "") return `${track.service}:${id}`;

  const duration =
    track.durationMs === null || track.durationMs === undefined
      ? "unknown"
      : String(Math.round(track.durationMs / 5_000));

  return `norm:${normalise(track.artists[0] ?? "")}|${normalise(track.title)}|${duration}`;
};

/**
 * The searches to run, in order: artist and title first, then the title alone.
 * The second recovers from a badly tagged artist (a soundtrack credit, a
 * featured artist listed as primary) without asking the catalog for something
 * as broad as a bare artist name.
 */
export const searchQueries = (track: MatchSubject): string[] => {
  const title = track.title.trim();
  const artist = track.artists[0]?.trim() ?? "";
  // A title that already names the artist ("Artist - Song" from an upload the
  // caller did not parse) would otherwise be searched as "Artist Artist - Song".
  const titleNamesArtist =
    artist !== "" && normalise(title).startsWith(`${normalise(artist)} `);
  const queries =
    artist === "" || titleNamesArtist ? [title] : [`${artist} ${title}`, title];

  return queries.filter(
    (query, index) => query !== "" && queries.indexOf(query) === index,
  );
};

/** A cached match remembers ids, not metadata, so the source's fields stand in. */
const cachedTrack = (
  track: TrackRef,
  service: ServiceId,
  targetId: string,
): TrackRef => ({
  service,
  id: targetId,
  title: track.title,
  artists: track.artists,
  isrc: track.isrc ?? null,
  album: track.album ?? null,
  durationMs: track.durationMs ?? null,
});

const flatten = (
  pages: ReadonlyArray<ReadonlyArray<TrackRef>>,
): TrackRef[] => pages.flatMap((page) => page);

/**
 * Whether a candidate names a different recording than the source.
 *
 * An ISRC identifies the recording itself, so when both sides have one and
 * they differ no amount of title or artist similarity makes the candidate the
 * same track. Such an answer is never treated as exact or cached: the mapping
 * would send every future track with the source ISRC to the wrong recording.
 */
const isrcConflict = (source: TrackRef, candidate: TrackRef): boolean => {
  const from = normaliseIsrc(source.isrc);
  const to = normaliseIsrc(candidate.isrc);

  return from !== null && to !== null && from !== to;
};

/** Drops duplicates a two-query search or an ISRC lookup already returned. */
const dedupe = (candidates: readonly TrackRef[]): TrackRef[] => {
  const seen = new Set<string>();

  return candidates.filter((candidate) => {
    const key = `${candidate.service}:${candidate.id}`;

    if (seen.has(key)) return false;

    seen.add(key);

    return true;
  });
};

const make = (
  options: MatcherOptions = {},
): Effect.Effect<MatcherService, never, MusicServices | MatchCache> =>
  Effect.gen(function* () {
    const music = yield* MusicServices;
    const cache = yield* MatchCache;
    const now = options.now ?? Date.now;
    const reviewLimit = options.reviewLimit ?? defaultReviewLimit;
    const searchLimit = options.searchLimit ?? defaultSearchLimit;

    /** Stores a confident answer; a review answer waits for the user. */
    const remember = (
      sourceKey: string,
      targetService: ServiceId,
      best: TrackRef,
      confidence: number,
    ) =>
      cache
        .put({
          sourceKey,
          targetService,
          targetId: best.id,
          confidence,
          updatedAt: now(),
        })
        .pipe(Effect.asVoid);

    /**
     * Runs one catalog query and flattens its pages. `take` bounds how many
     * pages are read even if a service ignores the requested limit, so a
     * misbehaving catalog cannot fill a Worker's memory with one query.
     */
    const search = (
      catalog: Catalog,
      connection: ServiceConnection,
      text: string,
    ): Effect.Effect<TrackRef[], ServiceError> =>
      catalog
        .search(connection, { text, limit: searchLimit })
        .pipe(Stream.take(searchLimit), Stream.runCollect, Effect.map(flatten));

    const result = (
      sourceKey: string,
      confidence: number,
      best: TrackRef | null,
      ranked: ReadonlyArray<ScoredCandidate<TrackRef>>,
      cached: boolean,
    ): MatchResult => ({
      status: bucket(confidence),
      confidence,
      best,
      candidates: ranked.slice(0, reviewLimit).map((option) => ({
        track: option.candidate,
        score: option.score,
      })),
      sourceKey,
      cached,
    });

    const match: MatcherService["match"] = (track, target) =>
      Effect.gen(function* () {
        const service = yield* music.get(target.service);
        const catalog = Option.getOrNull(service.catalog);

        if (catalog === null) {
          return yield* new ServiceNotSupported({
            service: target.service,
            capability: "catalog",
          });
        }

        const sourceKey = matchCacheKey(track);
        // The reader's clock is this matcher's clock, so the 30-day limit on
        // stored YouTube answers is measured the same way in tests.
        const cached = yield* cache.get(sourceKey, target.service, {
          now: now(),
        });

        if (cached !== null) {
          const best = cachedTrack(track, target.service, cached.targetId);

          return {
            ...result(sourceKey, cached.confidence, best, [], true),
            candidates: [{ track: best, score: cached.confidence }],
          };
        }

        const found: TrackRef[] = [];
        const isrc = normaliseIsrc(track.isrc);

        if (isrc !== null && catalog.supportsIsrc) {
          const lookup = yield* catalog.byIsrc(target.connection, isrc);

          if (Option.isSome(lookup)) {
            // The lookup named the recording, so trust an answer that omitted
            // its ISRC field: that is the whole point of asking. An answer
            // carrying a *different* ISRC is a different recording, though, so
            // it is only evidence for the search. It is pushed unchanged and
            // never cached under the source ISRC: caching it as exact would
            // send every track with this ISRC to the wrong recording.
            const returned = normaliseIsrc(lookup.value.isrc);

            if (returned === null || returned === isrc) {
              const exact: TrackRef = {
                ...lookup.value,
                isrc: lookup.value.isrc ?? isrc,
              };
              const confidence = score(track, exact);

              if (bucket(confidence) === "confident") {
                yield* remember(sourceKey, target.service, exact, confidence);

                return result(
                  sourceKey,
                  confidence,
                  exact,
                  [{ candidate: exact, score: confidence }],
                  false,
                );
              }

              found.push(exact);
            } else {
              found.push(lookup.value);
            }
          }
        }

        let ranked: ScoredCandidate<TrackRef>[] = [];

        for (const text of searchQueries(track)) {
          const page = yield* search(catalog, target.connection, text);

          found.push(...page);
          ranked = rankCandidates(track, dedupe(found));

          // A confident answer cannot be improved by the broader title query;
          // stopping here is what keeps a large transfer inside its quota.
          if (ranked[0] !== undefined && ranked[0].score >= 0.9) break;
        }

        const best = ranked[0];

        if (best === undefined) {
          return result(sourceKey, 0, null, [], false);
        }

        // A confident candidate that carries a different ISRC is still the
        // wrong recording; it may be offered for review but must not become
        // the source ISRC's permanent answer.
        if (
          bucket(best.score) === "confident" &&
          !isrcConflict(track, best.candidate)
        ) {
          yield* remember(sourceKey, target.service, best.candidate, best.score);
        }

        return result(sourceKey, best.score, best.candidate, ranked, false);
      });

    return { match } satisfies MatcherService;
  });

export class Matcher extends Context.Service<Matcher, MatcherService>()(
  "spotistats/matching/Matcher",
) {
  static readonly make = make;

  static readonly layer = (
    options?: MatcherOptions,
  ): Layer.Layer<Matcher, never, MusicServices | MatchCache> =>
    Layer.effect(this, this.make(options));
}