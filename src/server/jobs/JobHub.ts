import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, Option, Schema } from "effect";

import {
  JobEvent,
  type JobLiveEvent,
  type JobSnapshot,
} from "~/api/jobs";

import { DatabaseLive } from "../db";
import { Jobs as JobsStore } from "../db/jobs";
import type { Env } from "../env";
import { sqlStorage, type Sql } from "../userStore/sql";
import {
  migrateJobItems,
  putItems,
  readItemByKey,
  readItems,
  type JobItemsPage,
  type JobItemsQuery,
  type NewJobItem,
} from "./items";
import type {
  ItemsQuery,
  PublishReply,
  PutItemsReply,
} from "./protocol";
import {
  acceptsEvent,
  applyJobEvent,
  initialJobSnapshot,
  isTerminal,
  PROGRESS_WRITE_INTERVAL_MS,
  progressWritePlan,
} from "~/lib/jobs";

/** The last snapshot; small enough to rewrite on every event. */
const SNAPSHOT_KEY = "snapshot";

/** When `jobs.progress_json` was last written, for the one-per-second cap. */
const PROGRESS_WRITE_KEY = "progress_written_at";

/**
 * Live progress for one job, fanned out over hibernating WebSockets.
 *
 * One instance per job id: workflows publish typed events here, the object
 * stores the latest snapshot, broadcasts it to every open tab, and mirrors the
 * snapshot into `jobs.progress_json` at most once a second. D1 stays the source
 * of truth, so closing every tab loses nothing.
 */
export class JobHub extends DurableObject<Env> {
  private readonly sql: Sql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);

    this.sql = sqlStorage(ctx.storage);

    // The per-item list lives here too; the table is created before any RPC can
    // reach it, and `if not exists` makes the constructor idempotent.
    void ctx.blockConcurrencyWhile(async () => {
      migrateJobItems(this.sql);
    });
  }

  /** The job id this object was addressed by. */
  private jobId(): string | null {
    return this.ctx.id.name ?? null;
  }

  /** The latest snapshot, or a fresh queued one before the first event. */
  async snapshot(): Promise<JobSnapshot> {
    const stored = await this.ctx.storage.get<JobSnapshot>(SNAPSHOT_KEY);

    return stored ?? initialJobSnapshot(Date.now());
  }

  /**
   * Stores one event, broadcasts it, and mirrors the result to D1.
   *
   * A workflow retries steps, so a replayed event is accepted and applied
   * again; the snapshot is a pure function of the events seen. Progress writes
   * are throttled to one a second, terminal events are written immediately.
   */
  async publish(raw: unknown): Promise<PublishReply> {
    const decoded = Schema.decodeUnknownOption(JobEvent)(raw);

    if (Option.isNone(decoded)) return { kind: "invalid-event" };

    const event = decoded.value;
    const existing = await this.snapshot();

    const now = Math.max(Date.now(), existing.updatedAt);

    // A cancelled or finished job must not be resurrected by an event the
    // workflow published before it noticed. A replay of the same terminal
    // event is still accepted so a failed D1 write can be retried.
    if (!acceptsEvent(existing, event, now)) {
      return { kind: "ignored", snapshot: existing };
    }

    const snapshot = applyJobEvent(existing, event, now);
    const live =
      event.type === "item"
        ? await this.storeItemEvent(event)
        : event;

    await this.ctx.storage.put(SNAPSHOT_KEY, snapshot);
    this.broadcast(live);

    const syncError = await this.mirror(existing, snapshot, now);

    return { kind: "published", snapshot, syncError };
  }

  /** Writes one per-item row and returns the event with its stored id. */
  private async storeItemEvent(
    event: Extract<JobEvent, { type: "item" }>,
  ): Promise<JobLiveEvent> {
    putItems(this.sql, [event.item]);

    const stored = readItemByKey(this.sql, event.item.itemKey);

    // The upsert always writes the row, so a miss would mean the storage lost
    // it between two synchronous statements. Fall back to id 0 for the live
    // event rather than dropping the item from the streaming list.
    return { ...event, item: stored ?? { ...event.item, id: 0 } };
  }

  /** Pushes a live event to every connected tab. */
  private broadcast(event: JobLiveEvent): void {
    const message = JSON.stringify(event);

    for (const socket of this.ctx.getWebSockets()) {
      if (socket.readyState !== WebSocket.OPEN) continue;

      try {
        socket.send(message);
      } catch {
        // A socket that died between the check and the send is not a job
        // failure; the tab reconnects and receives the snapshot instead.
      }
    }
  }

  /**
   * Mirrors the snapshot into the job's D1 row.
   *
   * `progress_json` follows the snapshot but only once a second, because an
   * item event per matched track would otherwise mean a D1 write per track.
   * Status changes and terminal results are never throttled.
   */
  private async mirror(
    previous: JobSnapshot,
    snapshot: JobSnapshot,
    now: number,
    force = false,
  ): Promise<string | null> {
    const jobId = this.jobId();

    if (jobId === null) return "the job hub was addressed without a job id";

    const terminal = isTerminal(snapshot.status);
    const lastWrite =
      (await this.ctx.storage.get<number>(PROGRESS_WRITE_KEY)) ?? 0;
    const plan = progressWritePlan(
      previous,
      snapshot,
      lastWrite,
      now,
      PROGRESS_WRITE_INTERVAL_MS,
    );
    const writeProgress = force || plan.write;

    const program = Effect.gen(function* () {
      const jobs = yield* JobsStore;

      if (terminal) {
        const succeeded = snapshot.status === "succeeded";
        const resultJson =
          succeeded && snapshot.done !== null
            ? JSON.stringify(snapshot.done.result)
            : null;

        const written = yield* jobs.finish(
          jobId,
          {
            status: snapshot.status as "succeeded" | "failed" | "cancelled",
            resultJson,
            error:
              snapshot.failed !== null && snapshot.failed.reason !== "cancelled"
                ? snapshot.failed.error
                : null,
          },
          now,
        );

        // The row was finished with a different status first (a cancel raced
        // this event while the hub was unreachable). D1 is authoritative, so
        // keep its outcome and make the conflict visible.
        if (!written) {
          console.warn(
            `Job ${jobId} was already finished; keeping the stored outcome`,
          );
        }
      } else if (snapshot.status !== previous.status) {
        yield* jobs.setStatus(jobId, snapshot.status, now);
      }

      if (writeProgress) {
        yield* jobs.setProgress(jobId, JSON.stringify(snapshot), now);
      }
    });

    try {
      await Effect.runPromise(
        program.pipe(
          Effect.provide(
            JobsStore.layer.pipe(Layer.provide(DatabaseLive(this.env.DB))),
          ),
        ),
      );

      if (writeProgress) {
        await this.ctx.storage.put(PROGRESS_WRITE_KEY, now);
        // Any pending trailing flush was for progress this write superseded.
        await this.ctx.storage.deleteAlarm();
      } else if (plan.flushAtMs !== null) {
        await this.scheduleFlush(plan.flushAtMs);
      }

      return null;
    } catch (cause) {
      // The snapshot and the tabs are already updated, so report the failed
      // mirror rather than losing the event; the next publish retries it.
      return cause instanceof Error ? cause.message : String(cause);
    }
  }

  /**
   * Makes sure a skipped throttled write is not lost.
   *
   * One alarm per job is enough: if one is already due no later than this
   * flush, it will write the latest snapshot anyway.
   */
  private async scheduleFlush(atMs: number): Promise<void> {
    const pending = await this.ctx.storage.getAlarm();

    if (pending === null || pending > atMs) {
      await this.ctx.storage.setAlarm(atMs);
    }
  }

  /**
   * The trailing `progress_json` flush.
   *
   * A burst of events can end inside the one-second throttle window. The
   * stored snapshot is the newest progress, so the alarm writes that rather
   * than the event that happened to schedule it. A failed write sets a retry
   * rather than losing the flush to a transient D1 error.
   */
  async alarm(): Promise<void> {
    if (this.jobId() === null) return;

    const stored = await this.ctx.storage.get<JobSnapshot>(SNAPSHOT_KEY);

    if (stored === undefined) return;

    const now = Date.now();
    const error = await this.mirror(stored, stored, now, true);

    if (error !== null) {
      await this.ctx.storage.setAlarm(now + PROGRESS_WRITE_INTERVAL_MS);
    }
  }

  /** Writes a batch of item rows; the transfer workflow uses this. */
  putItemRows(items: readonly NewJobItem[]): PutItemsReply {
    return { inserted: putItems(this.sql, items) };
  }

  /** One page of item rows, for the review list and the live history. */
  items(query: ItemsQuery): JobItemsPage {
    const page: JobItemsQuery = {
      status: query.status,
      cursor: query.cursor,
      limit: query.limit,
      order: query.order,
    };

    return readItems(this.sql, page);
  }

  /**
   * The WebSocket upgrade.
   *
   * The worker's middleware has already checked the session and that the job
   * belongs to the account, so this only accepts the socket and sends the
   * snapshot a reconnecting tab needs before any new event.
   */
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    this.ctx.acceptWebSocket(server);

    const snapshot = await this.snapshot();

    server.send(JSON.stringify({ type: "snapshot", snapshot }));

    return new Response(null, { status: 101, webSocket: client });
  }

  /**
   * Clears this job's storage when the nightly sweep deletes the job's row.
   * The hub only holds a cache, so a failure here costs storage rather than
   * the durable record, which lives in D1.
   */
  async delete(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** A tab's ping is answered with the current snapshot; nothing else is read. */
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): void {
    if (message !== "snapshot") return;

    void this.snapshot()
      .then((snapshot) =>
        socket.send(JSON.stringify({ type: "snapshot", snapshot })),
      )
      .catch((cause: unknown) => {
        // A tab asking for the snapshot on a dead socket is not a job failure.
        console.error("Could not answer a job socket's snapshot request", cause);
      });
  }
}
