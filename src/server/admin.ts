import { Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql/SqlClient";

import { constantTimeEqual } from "./crypto";
import { DatabaseLive } from "./db";
import type { Env } from "./env";
import { describeFailure } from "./migration/errors";
import { legacyUserExists } from "./migration/legacy";
import {
  MigrationRunReport,
  encodeRunReport,
} from "./migration/report";
import { LegacyMigrations } from "./migration/runs";
import { ulid } from "~/lib/ulid";

/**
 * The migration's admin endpoints (T37, MIGRATION.md steps 10 to 12).
 *
 * These are raw routes beside the shared `HttpApi`: they authenticate with
 * `ADMIN_TOKEN` rather than a session, answer with their own JSON, and must
 * stay reachable while `MAINTENANCE_MODE` holds the site. They only exist for
 * the cutover; T41 removes them with the legacy perimeter.
 */

export const legacyMigrationPath = "/api/admin/migrations/legacy";

const noStore = { "cache-control": "no-store" } as const;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "cache-control": noStore["cache-control"],
      "content-type": "application/json; charset=utf-8",
    },
  });

const notFound = (): Response => json(404, { error: "not-found" });

const methodNotAllowed = (allow: string): Response =>
  new Response("Method Not Allowed", {
    status: 405,
    headers: { ...noStore, allow },
  });

/** Reads the bearer token; anything else is not an admin credential. */
export const readAdminToken = (request: Request): string | null => {
  const header = request.headers.get("authorization");

  if (header === null) return null;

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());

  return match?.[1]?.trim() || null;
};

/** A missing or wrong token is the same 401; the token is never echoed back. */
export const adminAuthorized = (
  request: Request,
  expected: string | undefined,
): boolean => {
  const token = readAdminToken(request);
  // A Worker secret is absent, not an empty string, when it has not been set;
  // trimming it must not throw and an absent token must never authorise.
  const secret = (expected ?? "").trim();

  if (token === null || secret === "") return false;

  return constantTimeEqual(token, secret);
};

/** Parses the stored report; a row from another build reads as null. */
const readReport = (text: string | null): MigrationRunReport | null => {
  if (text === null) return null;

  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(MigrationRunReport)(JSON.parse(text)),
    );
  } catch {
    return null;
  }
};

export interface AdminDependencies {
  readonly db: D1Database;
  readonly adminToken: string;
  /** The coordinator's binding; only this one admin route starts a workflow. */
  readonly legacyMigration: Env["LEGACY_MIGRATION"];
  /** Injected in tests so the run id and timestamps are deterministic. */
  readonly runId?: () => string;
  readonly now?: () => number;
}

export type AdminHandler = (request: Request) => Promise<Response>;

export const createAdminHandler = (deps: AdminDependencies): AdminHandler => {
  const database = DatabaseLive(deps.db);
  const services = Layer.mergeAll(
    LegacyMigrations.layer.pipe(Layer.provide(database)),
    database,
  );
  const now = deps.now ?? Date.now;
  const nextRunId = deps.runId ?? ulid;

  const run = <A, E>(
    program: Effect.Effect<A, E, LegacyMigrations | SqlClient>,
  ): Promise<A> =>
    Effect.runPromise(program.pipe(Effect.provide(services)));

  const start = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const requested = url.searchParams.get("user")?.trim() ?? "";
    const only = requested === "" ? null : requested;

    try {
      if (only !== null) {
        const exists = await run(
          Effect.gen(function* () {
            const sql = yield* SqlClient;

            return yield* legacyUserExists(sql, only);
          }),
        );

        if (!exists) return notFound();
      }

      const runId = nextRunId();

      await run(
        Effect.gen(function* () {
          const runs = yield* LegacyMigrations;

          yield* runs.create(runId, now());
        }),
      );

      try {
        await deps.legacyMigration.create({
          id: `legacy-${runId}`,
          params: { runId, only },
        });
      } catch (cause) {
        const message = describeFailure(cause);

        await run(
          Effect.gen(function* () {
            const runs = yield* LegacyMigrations;

            yield* runs.finish(
              runId,
              {
                status: "failed",
                reportJson: encodeRunReport([]),
                error: `Could not start the coordinator: ${message}`,
              },
              now(),
            );
          }),
        ).catch(() => undefined);

        return json(502, { error: "workflow-start-failed", message });
      }

      // 202: the run is accepted and progresses asynchronously; the caller
      // polls the GET with the returned id (MIGRATION.md step 10).
      return json(202, { id: runId });
    } catch (cause) {
      return json(502, { error: "database", message: describeFailure(cause) });
    }
  };

  const status = async (id: string): Promise<Response> => {
    try {
      const record = await run(
        Effect.gen(function* () {
          const runs = yield* LegacyMigrations;

          return yield* runs.byId(id);
        }),
      );

      if (record === null) return notFound();

      return json(200, {
        id: record.id,
        status: record.status,
        usersTotal: record.usersTotal,
        usersDone: record.usersDone,
        usersFailed: record.usersFailed,
        startedAt: record.createdAt,
        updatedAt: record.updatedAt,
        finishedAt: record.finishedAt,
        error: record.error,
        report: readReport(record.reportJson),
      });
    } catch (cause) {
      return json(502, { error: "database", message: describeFailure(cause) });
    }
  };

  return async (request) => {
    if (!adminAuthorized(request, deps.adminToken)) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { ...noStore, "www-authenticate": "Bearer" },
      });
    }

    const { pathname } = new URL(request.url, "http://localhost");

    if (pathname === legacyMigrationPath || pathname === `${legacyMigrationPath}/`) {
      return request.method.toUpperCase() === "POST"
        ? start(request)
        : methodNotAllowed("POST");
    }

    const prefix = `${legacyMigrationPath}/`;

    if (pathname.startsWith(prefix)) {
      const id = pathname.slice(prefix.length).replace(/\/$/, "");

      if (id === "" || id.includes("/")) return notFound();

      return request.method.toUpperCase() === "GET"
        ? status(id)
        : methodNotAllowed("GET");
    }

    return notFound();
  };
};

/** Schema for the admin GET body, so the runbook's parser cannot drift. */
export const AdminMigrationStatus = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(["running", "succeeded", "failed"]),
  usersTotal: Schema.Finite,
  usersDone: Schema.Finite,
  usersFailed: Schema.Finite,
  startedAt: Schema.Finite,
  updatedAt: Schema.Finite,
  finishedAt: Schema.NullOr(Schema.Finite),
  error: Schema.NullOr(Schema.String),
  report: Schema.NullOr(Schema.Json),
});
