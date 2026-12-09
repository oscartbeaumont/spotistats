import type { JobItemStatus, JobSnapshot } from "~/api/jobs";

import type { JobItemsPage, NewJobItem } from "./items";

/**
 * What a JobHub answers over RPC.
 *
 * Durable Object RPC has no typed error channel, so anything a caller can act
 * on is returned as data: an unknown event shape, a terminal job that ignores
 * a late event, or a D1 failure while mirroring the snapshot. Throwing would
 * reach the workflow as an opaque rejection string.
 */

export interface PublishAccepted {
  readonly kind: "published";
  readonly snapshot: JobSnapshot;
  /**
   * Set when the snapshot was stored and broadcast but `jobs.progress_json`
   * could not be written. The next publish retries it; the workflow can log it.
   */
  readonly syncError: string | null;
}

/** The event did not match the shared schema; nothing was stored. */
export interface PublishInvalid {
  readonly kind: "invalid-event";
}

/** A terminal job ignores progress from a workflow that outlived a cancel. */
export interface PublishIgnored {
  readonly kind: "ignored";
  readonly snapshot: JobSnapshot;
}

export type PublishReply = PublishAccepted | PublishInvalid | PublishIgnored;

export interface PutItemsReply {
  readonly inserted: number;
}

export interface ItemsQuery {
  readonly status: JobItemStatus | null;
  readonly cursor: number | null;
  readonly limit: number;
  /** Defaults to oldest first; the job page reads the newest matches. */
  readonly order?: "asc" | "desc";
}

export type { JobItemsPage, NewJobItem };
