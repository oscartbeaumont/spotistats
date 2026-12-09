import { Effect, Layer } from "effect";

import { UpstreamError } from "~/api/errors";

import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Sessions } from "../db/sessions";
import type { Env } from "../env";
import { originAllowed } from "../middleware-core";
import { Session } from "../session";
import { JobHubs, JobHubsLive } from "./hub";
import { Jobs, JobsLive } from "./jobs";
import { JobWorkflowsLive } from "./workflows";

/**
 * `GET /api/jobs/:id/live`: the WebSocket upgrade for one job.
 *
 * This runs in the Worker's middleware rather than in the `HttpApi` because
 * Workers hands a WebSocket to a Durable Object through `fetch`, and the
 * request must reach `JobHub` still carrying `Upgrade: websocket`. The worker
 * checks the session and ownership first; only then is the original request
 * forwarded, so a socket can never be opened for someone else's job.
 */

const livePath = /^\/api\/jobs\/([^/]+)\/live$/;

const plain = (body: string, status: number) =>
  new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

const failureResponse = (error: unknown): Response => {
  console.error("Job live socket failed", error);

  return plain("The job's live progress is unavailable.", 502);
};

export const createJobLiveHandler =
  (env: Env) =>
  async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url);
    const match = livePath.exec(url.pathname);

    if (match === null) return null;

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return plain("Expected a WebSocket upgrade.", 426);
    }

    if (
      !originAllowed(
        request.headers.get("Origin"),
        env.PUBLIC_ORIGIN,
        env.FLAGS_OVERRIDE !== undefined,
      )
    ) {
      return plain("Forbidden.", 403);
    }

    const jobId = match[1];

    if (jobId === undefined || jobId === "") return plain("Not Found.", 404);

    const hubsLayer = JobHubsLive(env);
    const databaseLayer = DatabaseLive(env.DB);
    const sessionLayer = Session.layer.pipe(
      Layer.provide(
        Layer.merge(Accounts.layer, Sessions.layer).pipe(
          Layer.provide(databaseLayer),
        ),
      ),
    );

    // The handler reads the hub and the session directly as well as through
    // `Jobs`, so all three are provided rather than only the jobs service.
    const jobsLayer = Layer.mergeAll(
      JobsLive().pipe(
        Layer.provide(hubsLayer),
        Layer.provide(JobWorkflowsLive(env)),
        Layer.provide(databaseLayer),
      ),
      hubsLayer,
      databaseLayer,
      sessionLayer,
    );

    const program = Effect.gen(function* () {
      const session = yield* Session;
      const resolved = yield* session.resolve(request);

      if (resolved === null) return plain("Unauthorized.", 401);

      const jobs = yield* Jobs;
      const job = yield* jobs.owned(resolved.account.id, jobId);

      if (job === null) return plain("Not Found.", 404);

      const hubs = yield* JobHubs;

      // The upgrade must be forwarded, not rebuilt, so the Durable Object sees
      // the same header and the same request.
      return yield* Effect.tryPromise({
        try: () => hubs.forJob(job.id).fetch(request),
        catch: (cause) =>
          new UpstreamError({
            service: "job-hub",
            message: `Could not open the live socket: ${cause instanceof Error ? cause.message : String(cause)}`,
            status: null,
          }),
      });
    }).pipe(
      Effect.provide(jobsLayer),
      Effect.catchIf(
        () => true,
        (error) => Effect.succeed(failureResponse(error)),
      ),
    );

    try {
      return await Effect.runPromise(program);
    } catch (cause) {
      console.error("Job live socket failed unexpectedly", cause);

      return plain("The job's live progress is unavailable.", 502);
    }
  };
