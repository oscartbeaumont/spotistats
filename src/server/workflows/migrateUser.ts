import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { encryptToken } from "../crypto";
import { DatabaseLive } from "../db";
import { Jobs as JobsRepo } from "../db/jobs";
import { CloudflareEnvLive, type Env } from "../env";
import { describeFailure, MigrationFailure } from "../migration/errors";
import {
  importLegacyAccount,
  readLegacyPage,
  readLegacyPlan,
  readLegacyUser,
  verifyMigration,
  type LegacyCursor,
  type LegacyPlan,
} from "../migration/legacy";
import {
  failedUserReport,
  type MigrateUserReport,
} from "../migration/report";
import { migrationJobId } from "../migration/scheduler";
import { UserStores, UserStoresLive } from "../userStore/client";

/**
 * One legacy account's history, moved into its UserStore (T37).
 *
 * Every unit is a Workflow step, so a Worker restart or a deploy replays from
 * the last finished step and the page writes stay idempotent: a legacy listen
 * id is the UserStore's `source_play_id`, and the store skips ids it already
 * has (ARCHITECTURE §4). The raw refresh token is read and sealed inside the
 * account step; it never appears in a step result, because Workflow history is
 * persisted.
 */

/** The coordinator's payload; one user per instance. */
export const MigrateUserPayload = Schema.Struct({
  runId: Schema.String,
  spotifyUserId: Schema.String,
});

export type MigrateUserPayload = typeof MigrateUserPayload.Type;

/** Reads 5,000 legacy listens per page (the task's page size). */
export const legacyPageSize = 5_000;

/**
 * How many plays go over RPC at once. A Durable Object RPC message is capped
 * at 1 MiB and 5,000 track refs can exceed it, so a page is read whole and
 * written in chunks. Chunks are safe: the store dedupes on the source play id.
 */
export const ingestChunkSize = 1_000;

/** A guard against a cursor that never advances; 70k plays is 14 pages. */
const maxPages = 1_000;

interface PageResult {
  readonly inserted: number;
  readonly duplicates: number;
  readonly skipped: number;
  readonly nextCursor: LegacyCursor | null;
}

type MigrationLayers = JobsRepo | UserStores | SqlClient;

export class MigrateUserWorkflow extends WorkflowEntrypoint<Env> {
  private layersCache: Layer.Layer<MigrationLayers> | null = null;

  /** The global database plus the account's store, built once per instance. */
  private layers(): Layer.Layer<MigrationLayers> {
    if (this.layersCache !== null) return this.layersCache;

    const env = this.env;
    const database = Layer.orDie(DatabaseLive(env.DB));
    const jobs = JobsRepo.layer.pipe(Layer.provide(database));
    const stores = UserStoresLive.pipe(Layer.provide(CloudflareEnvLive(env)));

    this.layersCache = Layer.mergeAll(jobs, stores, database);

    return this.layersCache;
  }

  private runEffect<A, E>(
    program: Effect.Effect<A, E, MigrationLayers>,
  ): Promise<A> {
    return Effect.runPromise(program.pipe(Effect.provide(this.layers())));
  }

  async run(
    event: Readonly<WorkflowEvent<unknown>>,
    step: WorkflowStep,
  ): Promise<MigrateUserReport> {
    const startedAt = Date.now();
    const payload = Option.getOrNull(
      Schema.decodeUnknownOption(MigrateUserPayload)(event.payload),
    );

    if (payload === null) {
      throw new Error("This migration payload is not one this build understands.");
    }

    const { runId, spotifyUserId } = payload;
    const jobId = migrationJobId(runId, spotifyUserId);
    const env = this.env;

    let accountId: string | null = null;
    let jobStarted = false;
    let plan: LegacyPlan | null = null;
    let duplicates = 0;
    let skipped = 0;

    try {
      const planned = await step.do(
        "plan",
        { retries: { limit: 3, delay: "5 seconds" } },
        () =>
          this.runEffect(
            Effect.gen(function* () {
              const sql = yield* SqlClient;

              return yield* readLegacyPlan(sql, spotifyUserId);
            }),
          ),
      );

      plan = planned;

      const account = await step.do(
        "account",
        { retries: { limit: 3, delay: "10 seconds" } },
        () =>
          this.runEffect(
            Effect.gen(function* () {
              const sql = yield* SqlClient;
              const user = yield* readLegacyUser(sql, spotifyUserId);

              if (user === null) {
                return yield* new MigrationFailure({
                  message: `The legacy user ${spotifyUserId} no longer exists.`,
                });
              }

              const sealed =
                user.refreshToken === null
                  ? null
                  : yield* encryptToken(
                      env.TOKEN_ENCRYPTION_KEY,
                      user.refreshToken,
                    ).pipe(
                      Effect.mapError(
                        (error) =>
                          new MigrationFailure({
                            message: `The legacy refresh token could not be sealed: ${error.message}`,
                          }),
                      ),
                    );

              return yield* importLegacyAccount(sql, user, sealed, Date.now());
            }),
          ),
      );

      accountId = account.accountId;

      await step.do("store", { retries: { limit: 3, delay: "5 seconds" } }, () =>
        this.runEffect(
          Effect.gen(function* () {
            const stores = yield* UserStores;

            yield* Effect.tryPromise({
              try: () =>
                stores.forAccount(account.accountId).init(account.accountId),
              catch: (cause) =>
                new MigrationFailure({
                  message: `Could not initialise the history store: ${describeFailure(cause)}`,
                }),
            });
          }),
        ),
      );

      await step.do("job", { retries: { limit: 3, delay: "5 seconds" } }, () =>
        this.runEffect(
          Effect.gen(function* () {
            const jobs = yield* JobsRepo;
            const now = Date.now();
            const existing = yield* jobs.byId(jobId);

            if (existing === null) {
              const created = yield* jobs.create(
                {
                  id: jobId,
                  accountId: account.accountId,
                  kind: "migrate",
                  paramsJson: JSON.stringify({ runId, spotifyUserId }),
                },
                now,
              );

              // A migrate row is never refused by the account's job cap, so
              // null means the insert genuinely did not happen. Continuing
              // would run the migration against a job row that does not exist.
              if (created === null) {
                return yield* new MigrationFailure({
                  message: "Could not create the migration's job row.",
                });
              }
            }

            yield* jobs.setStatus(jobId, "running", now);
          }),
        ),
      );

      jobStarted = true;

      let cursor: LegacyCursor | null = null;
      let page = 0;

      for (;;) {
        const result = await step.do(
          `page:${page}`,
          {
            retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
          },
          () =>
            this.migratePage(
              spotifyUserId,
              account.accountId,
              jobId,
              planned,
              cursor,
            ),
        );

        duplicates += result.duplicates;
        skipped += result.skipped;

        if (result.nextCursor === null) break;

        cursor = result.nextCursor;
        page += 1;

        if (page >= maxPages) {
          throw new Error(
            `The legacy history for ${spotifyUserId} did not end after ${maxPages} pages.`,
          );
        }
      }

      const verification = await step.do(
        "verify",
        { retries: { limit: 3, delay: "5 seconds" } },
        () =>
          this.runEffect(
            Effect.gen(function* () {
              const stores = yield* UserStores;
              const store = stores.forAccount(account.accountId);
              const counts = yield* Effect.tryPromise({
                try: () => store.counts(),
                catch: (cause) =>
                  new MigrationFailure({
                    message: `Could not read the migrated history: ${describeFailure(cause)}`,
                  }),
              });
              const spotify = counts.bySource.find(
                (source) => source.source === "spotify",
              );

              return verifyMigration({
                plan: planned,
                migratedPlays: spotify?.plays ?? 0,
                // Only the copied source: an account may already hold other
                // sources from a sign-in before the cutover.
                migratedListeningMs: spotify?.listeningMs ?? 0,
              });
            }),
          ),
      );

      const report: MigrateUserReport = {
        spotifyUserId,
        status: verification.passed ? "succeeded" : "failed",
        accountId: account.accountId,
        legacyListens: verification.legacyListens,
        migratedPlays: verification.migratedPlays,
        duplicates,
        skipped,
        legacyListeningMs: verification.legacyListeningMs,
        migratedListeningMs: verification.migratedListeningMs,
        countsMatch: verification.countsMatch,
        listeningMsMatch: verification.listeningMsMatch,
        error: verification.passed
          ? null
          : `Verification failed: legacy ${verification.legacyListens} listens / ${verification.legacyListeningMs} ms, store ${verification.migratedPlays} / ${verification.migratedListeningMs} ms.`,
        durationMs: Date.now() - startedAt,
      };

      await this.finish(
        step,
        account.accountId,
        jobId,
        report,
        verification.passed,
      );

      return report;
    } catch (cause) {
      const partial: MigrateUserReport = {
        ...failedUserReport(
          spotifyUserId,
          describeFailure(cause),
          Date.now() - startedAt,
        ),
        accountId,
        legacyListens: plan?.listens ?? null,
        legacyListeningMs: plan?.listeningMs ?? null,
        duplicates,
        skipped,
      };

      if (jobStarted && accountId !== null) {
        await this.finish(step, accountId, jobId, partial, false).catch(
          () => undefined,
        );
      }

      return partial;
    }
  }

  /** Reads one page of legacy listens and writes it, in RPC-sized chunks. */
  private async migratePage(
    spotifyUserId: string,
    accountId: string,
    jobId: string,
    plan: LegacyPlan,
    cursor: LegacyCursor | null,
  ): Promise<PageResult> {
    const page = await this.runEffect(
      Effect.gen(function* () {
        const sql = yield* SqlClient;

        return yield* readLegacyPage(sql, spotifyUserId, {
          after: cursor,
          limit: legacyPageSize,
        });
      }),
    );

    let inserted = 0;
    let duplicates = 0;
    let skipped = 0;

    for (let offset = 0; offset < page.plays.length; offset += ingestChunkSize) {
      const plays = page.plays.slice(offset, offset + ingestChunkSize);
      const result = await this.runEffect(
        Effect.gen(function* () {
          const stores = yield* UserStores;

          return yield* Effect.tryPromise({
            try: () =>
              stores.forAccount(accountId).ingest({ source: "spotify", plays }),
            catch: (cause) =>
              new MigrationFailure({
                message: `Could not write a page of legacy plays: ${describeFailure(cause)}`,
              }),
          });
        }),
      );

      inserted += result.inserted;
      duplicates += result.duplicates;
      skipped += result.skipped;
    }

    await this.runEffect(
      Effect.gen(function* () {
        const jobs = yield* JobsRepo;

        yield* jobs.setProgress(
          jobId,
          JSON.stringify({
            status: "running",
            phase: "migrating",
            progress: {
              done: inserted,
              total: plan.listens,
              label: `Copying legacy plays for ${spotifyUserId}`,
            },
            needsReview: null,
            quotaWait: null,
            done: null,
            failed: null,
            updatedAt: Date.now(),
          }),
          Date.now(),
        );
      }),
    );

    return { inserted, duplicates, skipped, nextCursor: page.nextCursor };
  }

  /** Records which store was migrated and closes the admin-only job. */
  private async finish(
    step: WorkflowStep,
    accountId: string,
    jobId: string,
    report: MigrateUserReport,
    passed: boolean,
  ): Promise<void> {
    await step.do(
      passed ? "mark-migrated" : "record-failure",
      { retries: { limit: 3, delay: "5 seconds" } },
      () =>
        this.runEffect(
          Effect.gen(function* () {
            const stores = yield* UserStores;
            const jobs = yield* JobsRepo;
            const now = Date.now();

            if (passed) {
              yield* Effect.tryPromise({
                try: () =>
                  stores.forAccount(accountId).markLegacyMigrated(now),
                catch: (cause) =>
                  new MigrationFailure({
                    message: `Could not record the migration: ${describeFailure(cause)}`,
                  }),
              });
            }

            yield* jobs.finish(
              jobId,
              {
                status: passed ? "succeeded" : "failed",
                resultJson: JSON.stringify(report),
                error: passed ? null : report.error,
              },
              now,
            );
          }),
        ),
    );
  }
}
