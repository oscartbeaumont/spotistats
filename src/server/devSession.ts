import { Effect, Layer } from "effect";

import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities } from "./db/identities";
import { Sessions } from "./db/sessions";
import { isServiceId } from "./services/model";
import { Session, sessionCookieName, sessionLifetimeMs } from "./session";

/**
 * A development-only sign-in for the QA scenarios.
 *
 * The real sign-in goes through a music service's consent screen, which a
 * scripted browser cannot complete. This creates a throwaway account and a
 * session cookie directly, so the signed-in screens can be reviewed at both
 * sizes. It is only reachable when the middleware is built with
 * `isDevelopment` (a local `cf dev` run), and never in production.
 */

export const devSessionPath = "/__dev/session";

interface DevSessionRequest {
  readonly displayName?: unknown;
  readonly timezone?: unknown;
  /** Services to link, so the shell shows a connected-service state. */
  readonly services?: unknown;
  /**
   * Links one tokenless identity with history on, so QA can review a page
   * that branches on the connection. The fake identity can never reach a
   * provider.
   */
  readonly linkService?: unknown;
}

const displayNameOf = (body: DevSessionRequest | null): string => {
  const value = body?.displayName;

  if (typeof value !== "string") return "QA Listener";

  const trimmed = value.trim().slice(0, 80);

  return trimmed === "" ? "QA Listener" : trimmed;
};

const timezoneOf = (body: DevSessionRequest | null): string => {
  const value = body?.timezone;

  return typeof value === "string" && value.length > 0 && value.length <= 64
    ? value
    : "UTC";
};

/**
 * Fake connections for the QA scenarios. They carry no usable token: the
 * scenarios stub the API they exercise, and a real upstream call from a
 * development account would be a live request, which QA never makes.
 */
const servicesOf = (body: DevSessionRequest | null): ReadonlyArray<string> => {
  const value = body?.services;

  if (!Array.isArray(value)) return [];

  return value
    .filter((service): service is string => typeof service === "string")
    .filter((service) => isServiceId(service))
    .slice(0, 5);
};

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
} as const;

export function createDevSessionHandler(source: { readonly DB: D1Database }) {
  const Data = Layer.mergeAll(
    Accounts.layer,
    Sessions.layer,
    Identities.layer,
  ).pipe(Layer.provide(DatabaseLive(source.DB)));
  const Live = Session.layer.pipe(Layer.provideMerge(Data));

  return async (request: Request): Promise<Response | null> => {
    const url = new URL(request.url, "http://localhost");

    if (url.pathname !== devSessionPath) return null;

    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "method" }), {
        status: 405,
        headers: JSON_HEADERS,
      });
    }

    const body: DevSessionRequest | null = await request
      .json()
      .then((value: unknown) =>
        typeof value === "object" && value !== null
          ? (value as DevSessionRequest)
          : null,
      )
      .catch(() => null);

    const linkService =
      typeof body?.linkService === "string" && isServiceId(body.linkService)
        ? body.linkService
        : null;

    const created = await Effect.runPromise(
      Effect.gen(function* () {
        const accounts = yield* Accounts;
        const identities = yield* Identities;
        const session = yield* Session;
        const now = Date.now();
        const account = yield* accounts.create(
          {
            displayName: displayNameOf(body),
            timezone: timezoneOf(body),
          },
          now,
        );

        const linked = servicesOf(body);
        const extra =
          linkService !== null && !linked.includes(linkService)
            ? [linkService]
            : [];

        for (const service of [...linked, ...extra]) {
          const identity = {
            accountId: account.id,
            service,
            externalUserId: `qa-${account.id}-${service}`,
            displayName: account.displayName,
            scopes: "",
          };

          yield* identities.link(
            service === linkService
              ? {
                  ...identity,
                  historySync: "on" as const,
                  historyConsentedAt: now,
                }
              : identity,
            now,
          );
        }

        const fresh = yield* session.create(
          account.id,
          request.headers.get("user-agent"),
        );

        return { account, token: fresh.token };
      }).pipe(Effect.provide(Live), Effect.orDie),
    );

    return new Response(
      JSON.stringify({
        account: {
          id: created.account.id,
          displayName: created.account.displayName,
        },
      }),
      {
        status: 201,
        headers: {
          ...JSON_HEADERS,
          "set-cookie": `${sessionCookieName}=${created.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
            sessionLifetimeMs / 1000,
          )}`,
        },
      },
    );
  };
}
