import { Context, Layer } from "effect";

import type { JobEvent, JobSnapshot } from "~/api/jobs";

import type { JobItemsPage, NewJobItem } from "./items";
import type {
  ItemsQuery,
  PublishReply,
  PutItemsReply,
} from "./protocol";

/**
 * The Effect service that hands callers a job's JobHub stub.
 *
 * Handlers and the jobs service ask for a job id, not a binding, so tests can
 * stand in a fake hub and nothing else has to know how Durable Object ids are
 * derived.
 */

/** The RPC surface the rest of the server uses. */
export interface JobHubStub {
  publish(event: JobEvent): Promise<PublishReply>;
  snapshot(): Promise<JobSnapshot>;
  putItemRows(items: readonly NewJobItem[]): Promise<PutItemsReply>;
  items(query: ItemsQuery): Promise<JobItemsPage>;
  fetch(request: Request): Promise<Response>;
  /** Removes the hub's storage; called for a job the nightly sweep deleted. */
  delete(): Promise<void>;
}

/** The binding surface, narrowed so tests can replace the platform. */
export interface JobHubNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): JobHubStub;
}

export interface JobHubsShape {
  readonly forJob: (jobId: string) => JobHubStub;
}

export class JobHubs extends Context.Service<JobHubs, JobHubsShape>()(
  "spotistats/jobs/JobHubs",
) {}

export const JobHubsLive = (source: {
  readonly JOB_HUB: JobHubNamespace;
}): Layer.Layer<JobHubs> =>
  Layer.succeed(JobHubs, {
    forJob: (jobId) =>
      source.JOB_HUB.get(source.JOB_HUB.idFromName(jobId)),
  });
