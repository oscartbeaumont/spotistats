import { Context, Effect, Layer, Option, Schema } from "effect";

import { UpstreamError } from "~/api/errors";

import { Identities } from "../db/identities";
import { Flags, type FlagsSource } from "../flags";
import type { MusicService } from "../services/MusicService";
import { MusicServices } from "../services/registry";
import { autoPauseAfterMs, isSyncableService } from "./policy";

/**
 * The quarter-hourly fan-out (ARCHITECTURE §2, T13).
 *
 * The cron does no upstream work itself: it picks the identities that are due,
 * drops those whose service is off or has no history source, and hands the
 * rest to the queue. Keeping the selection here means the consumer only ever
 * looks at one identity, and a slow service cannot hold up the trigger.
 */

/** The body the sync producer sends for one connection. */
export const SyncMessage = Schema.Struct({ identityId: Schema.String });

export type SyncMessage = typeof SyncMessage.Type;

/**
 * Reads one queue body. A message this build does not understand (an older
 * deployment, a hand-published test body) is `null` and the worker acks it
 * rather than retrying it forever.
 */
export const decodeSyncMessage = (body: unknown): string | null =>
  Option.getOrNull(
    Schema.decodeUnknownOption(SyncMessage)(body).pipe(
      Option.map((message) => message.identityId),
    ),
  );

/**
 * How many identities one trigger may hand over. The queue's own send limit is
 * 100 messages a call, so the fan-out is always split into batches of that
 * size regardless of this cap.
 */
export const duePerRun = 500;

/** Cloudflare Queues accepts at most 100 messages per `sendBatch`. */
export const syncQueueBatchSize = 100;

/**
 * How far the fan-out spreads one run's syncs, in seconds. Every connection on
 * the same 15-minute interval comes due in the same cron run, and sending them
 * all at once bursts past the upstream limiter (after the cutover, 199 of 315
 * Spotify syncs were rate limited in one run). Ten minutes keeps each sync
 * inside its own interval.
 */
export const syncSpreadSeconds = 600;

/**
 * A stable delay for one identity, so its syncs land at the same point in the
 * window every run and connections stay evenly spread (FNV-1a of the id).
 */
export const syncDelaySeconds = (identityId: string): number => {
  let hash = 0x811c9dc5;

  for (let index = 0; index < identityId.length; index += 1) {
    hash ^= identityId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }

  return hash % syncSpreadSeconds;
};

/** The shape of the queue binding the fan-out needs; the Worker passes the rest. */
export interface SyncQueueBinding {
  sendBatch(
    messages: { body: SyncMessage; delaySeconds?: number }[],
  ): Promise<void>;
}

/**
 * Adapts the Worker's queue binding. The platform's `sendBatch` answers with a
 * delivery receipt the fan-out does not read; the adapter swallows it so the
 * sync engine never sees a platform-specific response type.
 */
export const queueBinding = (queue: Queue<SyncMessage>): SyncQueueBinding => ({
  sendBatch: async (messages) => {
    await queue.sendBatch(messages);
  },
});

export interface SyncQueueShape {
  /**
   * Enqueues every id, in batches the platform accepts; returns how many.
   * `spread` staggers delivery across the window (the cron's fan-out); a
   * manual refresh leaves it off so it runs straight away.
   */
  readonly enqueue: (
    identityIds: readonly string[],
    options?: { readonly spread?: boolean },
  ) => Effect.Effect<number, UpstreamError>;
}

const queueFailure =
  (message: string) =>
  (cause: unknown): UpstreamError =>
    new UpstreamError({
      service: "queue",
      message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
      status: null,
    });

export class SyncQueue extends Context.Service<SyncQueue, SyncQueueShape>()(
  "spotistats/sync/Queue",
) {}

/** Splits the ids into batches and reports how many were accepted. */
const enqueueInBatches = (
  binding: SyncQueueBinding,
  identityIds: readonly string[],
  spread: boolean,
): Effect.Effect<number, UpstreamError> =>
  Effect.gen(function* () {
    let accepted = 0;

    for (
      let offset = 0;
      offset < identityIds.length;
      offset += syncQueueBatchSize
    ) {
      const batch = identityIds
        .slice(offset, offset + syncQueueBatchSize)
        .map((identityId) =>
          spread
            ? { body: { identityId }, delaySeconds: syncDelaySeconds(identityId) }
            : { body: { identityId } },
        );

      if (batch.length === 0) continue;

      yield* Effect.tryPromise({
        try: () => binding.sendBatch(batch),
        catch: queueFailure("Failed to enqueue the due syncs"),
      });

      accepted += batch.length;
    }

    return accepted;
  });

export const SyncQueueLive = (
  binding: SyncQueueBinding,
): Layer.Layer<SyncQueue> =>
  Layer.succeed(SyncQueue, {
    enqueue: (identityIds, options) =>
      enqueueInBatches(binding, identityIds, options?.spread === true),
  });

export interface SyncSchedulerShape {
  /**
   * Resumes syncs for accounts that came back, then enqueues the due
   * connections. Returns how many messages were sent.
   */
  readonly enqueueDue: Effect.Effect<number, UpstreamError>;
}

export interface SyncSchedulerOptions {
  readonly source: FlagsSource;
  /** The implementations this build ships; flags decide which are on. */
  readonly services: readonly MusicService[];
  /** The Worker's queue binding. */
  readonly queue: SyncQueueBinding;
  /** Injected in tests so the due window is deterministic. */
  readonly now?: () => number;
}

const make = (
  options: SyncSchedulerOptions,
): Effect.Effect<
  SyncSchedulerShape,
  never,
  Identities | SyncQueue | MusicServices
> =>
  Effect.gen(function* () {
    const identities = yield* Identities;
    const queue = yield* SyncQueue;
    const music = yield* MusicServices;
    const now = options.now ?? Date.now;

    const enqueueDue = Effect.gen(function* () {
      const at = now();

      const syncable = (yield* music.enabled()).filter(isSyncableService);

      // A disabled service is not touched at all, not even resumed.
      if (syncable.length === 0) return 0;

      // A visit is what ends a pause (ARCHITECTURE §3). The resume lives in the
      // cron rather than the sign-in path so every writer of `history_sync`
      // is one module; the account's last-seen time is the signal either way.
      yield* identities.resumeRecentlySeen(
        at - autoPauseAfterMs,
        at,
        syncable,
      );

      const due = yield* identities.due(at, duePerRun, syncable);

      if (due.length === 0) return 0;

      return yield* queue.enqueue(
        due.map((identity) => identity.id),
        { spread: true },
      );
    });

    return { enqueueDue } satisfies SyncSchedulerShape;
  });

/**
 * The scheduler is built per Worker run with the Worker's flags source, so a
 * flag flipped in Flagship is picked up by the next trigger. The fan-out reads
 * flags for the `sync` targeting key: a scheduled run has no request account,
 * and service flags are rolled out to everyone at launch.
 */
export class SyncScheduler extends Context.Service<
  SyncScheduler,
  SyncSchedulerShape
>()("spotistats/sync/Scheduler") {
  static readonly make = make;

  static readonly layer = (
    options: SyncSchedulerOptions,
  ): Layer.Layer<SyncScheduler, never, Identities> =>
    Layer.effect(this, this.make(options)).pipe(
      Layer.provide(
        Layer.mergeAll(
          SyncQueueLive(options.queue),
          MusicServices.layer(options.services).pipe(
            Layer.provide(Flags.layer(options.source, "sync")),
          ),
        ),
      ),
    );
}
