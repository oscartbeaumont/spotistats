import { Effect, Layer } from "effect";

import { normalizeUsername, validateUsername } from "~/lib/usernames";

import { DatabaseLive } from "./db";
import { Accounts } from "./db/accounts";
import { Identities, type NewIdentity } from "./db/identities";
import { Profiles } from "./db/profiles";
import { Sessions } from "./db/sessions";
import { Usernames } from "./db/usernames";
import type { Env } from "./env";
import type { ServiceId } from "./services/model";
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
 *
 * Connections can be asked for two ways: `services` (plus `linkService` for one
 * with history on) keeps a scenario short, while `identities` lets it name the
 * display name or scopes a page shows. Both end in tokenless rows scoped to the
 * throwaway account: a real upstream call from a development account would be a
 * live request, which QA never makes.
 */

export const devSessionPath = "/__dev/session";

/**
 * The bindings the handler needs. The history store is optional so the unit
 * test can drive the identity behaviour with just the database; only a
 * `publicProfile` request reaches it.
 */
export interface DevSessionSource {
  readonly DB: D1Database;
  readonly USER_STORE?: Env["USER_STORE"];
  /**
   * The explicit opt-in for this route. It is `"on"` only in a developer's
   * `.dev.vars`, so a local run that merely sets `FLAGS_OVERRIDE` does not
   * grow an account-creating endpoint. Anything else (including absent) is a
   * 404, the same answer as a route this build does not ship.
   */
  readonly DEV_SESSION?: string;
}

interface DevSessionRequest {
  readonly displayName?: unknown;
  readonly timezone?: unknown;
  /** Services to link, so the shell shows a connected-service state. */
  readonly services?: unknown;
  /**
   * Links one tokenless identity with history on, so QA can review a page
   * that branches on the connection.
   */
  readonly linkService?: unknown;
  /** Per-service options when a page shows the connection's own details. */
  readonly identities?: unknown;
  /**
   * Makes the account a public profile with this name and seeds a month of
   * plays, so the SSR page can be reviewed with real data (T34). Development
   * only; an unknown or invalid name is ignored.
   */
  readonly publicProfile?: unknown;
  /**
   * `false` claims the name but leaves the profile private, so QA can compare
   * the private response with an unknown name. Defaults to public.
   */
  readonly profilePublic?: unknown;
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

interface DevIdentityRequest {
  readonly service?: unknown;
  readonly displayName?: unknown;
  readonly externalUserId?: unknown;
  readonly scopes?: unknown;
  /** A picture, so a seeded public profile can show a real avatar. */
  readonly avatarUrl?: unknown;
}

const serviceOf = (value: unknown): ServiceId | null => {
  if (typeof value !== "string" || !isServiceId(value)) return null;

  return value;
};

const textOf = (value: unknown, fallback: string, limit: number): string => {
  if (typeof value !== "string") return fallback;

  const trimmed = value.trim().slice(0, limit);

  return trimmed === "" ? fallback : trimmed;
};

const servicesOf = (body: DevSessionRequest | null): readonly ServiceId[] => {
  const value = body?.services;

  if (!Array.isArray(value)) return [];

  return value
    .map(serviceOf)
    .filter((service): service is ServiceId => service !== null)
    .slice(0, 5);
};

/** The identities to link, in the order they were first asked for. */
const identitiesOf = (
  body: DevSessionRequest | null,
  accountId: string,
  accountName: string,
  now: number,
): readonly NewIdentity[] => {
  /** The per-service options, or an empty object for a plain `services` entry. */
  const requested = new Map<ServiceId, DevIdentityRequest>();

  if (Array.isArray(body?.identities)) {
    for (const entry of body.identities) {
      if (typeof entry !== "object" || entry === null) continue;

      const request = entry as DevIdentityRequest;
      const service = serviceOf(request.service);

      if (service !== null && !requested.has(service)) {
        requested.set(service, request);
      }
    }
  }

  for (const service of servicesOf(body)) {
    if (!requested.has(service)) requested.set(service, {});
  }

  const linkService = serviceOf(body?.linkService);

  if (linkService !== null && !requested.has(linkService)) {
    requested.set(linkService, {});
  }

  return [...requested.entries()].map(([service, request]) => {
    const identity: NewIdentity = {
      accountId,
      service,
      // The pair (service, external id) is unique across the database, so a
      // fresh account needs its own: reusing `qa-spotify` would resolve to the
      // first QA account's row and link nothing.
      externalUserId: textOf(
        request.externalUserId,
        `qa-${accountId}-${service}`,
        80,
      ),
      displayName: textOf(request.displayName, accountName, 80),
      avatarUrl:
        typeof request.avatarUrl === "string" &&
        request.avatarUrl.trim() !== ""
          ? request.avatarUrl.trim().slice(0, 2048)
          : null,
      scopes:
        typeof request.scopes === "string" ? request.scopes.slice(0, 500) : "",
      // Linked without a credential: the connection is visible to every page
      // that reads the identity, and an upstream call fails as it would for a
      // revoked token rather than pretending to succeed.
      accessTokenEnc: null,
      refreshTokenEnc: null,
    };

    return service === linkService
      ? { ...identity, historySync: "on" as const, historyConsentedAt: now }
      : identity;
  });
};

/** The public profile name a request asks for, or null when it asks for none. */
const requestedProfile = (body: DevSessionRequest | null): string | null => {
  const value = body?.publicProfile;

  if (typeof value !== "string") return null;

  const name = normalizeUsername(value);

  return name.length > 0 && validateUsername(name) === "ok" ? name : null;
};

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json; charset=utf-8",
} as const;

export function createDevSessionHandler(source: DevSessionSource) {
  const Data = Layer.mergeAll(
    Accounts.layer,
    Sessions.layer,
    Identities.layer,
    Profiles.layer,
    Usernames.layer,
  ).pipe(Layer.provide(DatabaseLive(source.DB)));
  const Live = Session.layer.pipe(Layer.provideMerge(Data));

  return async (request: Request): Promise<Response | null> => {
    // Checked before the path so a build without the opt-in has no route at
    // all, rather than one that answers 405 to a probe.
    if (source.DEV_SESSION !== "on") return null;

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

    const profileName = requestedProfile(body);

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

        const linked = yield* Effect.forEach(
          identitiesOf(body, account.id, account.displayName, now),
          (identity) =>
            identities
              .link(identity, now)
              .pipe(Effect.map((result) => result.identity)),
        );

        // T34: a public profile with real summary data, so the SSR page can
        // be screenshotted. A name another QA run already took gets a short
        // suffix; the scenario reads the final name from the response.
        let profile: { username: string } | null = null;

        if (profileName !== null) {
          const profiles = yield* Profiles;
          const names = yield* Usernames;

          yield* profiles.ensure(account.id, now);

          let username = profileName;
          let claimed = yield* names.claim(username, account.id, now);

          if (claimed === null) {
            username = `${profileName.slice(0, 15)}_${now.toString(36).slice(-4)}`;
            claimed = yield* names.claim(username, account.id, now);

            if (claimed === null) username = "";
          }

          if (username !== "") {
            const isPublic = body?.profilePublic !== false;

            if (isPublic) {
              yield* profiles.update(
                account.id,
                { isPublic: true, period: "30d" },
                now,
              );

              // A seeded connection with a picture supplies the public
              // avatar, so QA reviews a real face rather than the initials.
              // Spotify wins when it is one of them; otherwise the first
              // connection that has a picture does.
              const withAvatar = linked.filter(
                (identity) => identity.avatarUrl !== null,
              );
              const avatar =
                withAvatar.find(
                  (identity) => identity.service === "spotify",
                ) ?? withAvatar[0];

              if (avatar !== undefined && isServiceId(avatar.service)) {
                yield* profiles.setAvatarService(
                  account.id,
                  avatar.service,
                  now,
                );
              }
            }

            yield* profiles.setUsername(account.id, username, now);

            const namespace = source.USER_STORE;

            if (isPublic && namespace !== undefined) {
              // Load the fixture only when a scenario asks for it, so a
              // production Worker never evaluates the sample history.
              const { publicProfileFixture } = yield* Effect.promise(
                () => import("./devProfile"),
              );
              const stub = namespace.get(namespace.idFromName(account.id));
              const plays = publicProfileFixture(now);

              yield* Effect.promise(async () => {
                await stub.init(account.id);
                await stub.setTimezone(timezoneOf(body));
                // Batches of 500 keep one RPC payload small; 1,734 plays land
                // in four calls.
                for (let index = 0; index < plays.length; index += 500) {
                  await stub.ingest({
                    source: "spotify",
                    plays: plays.slice(index, index + 500),
                  });
                }
              });
            }

            profile = { username };
          }
        }

        const fresh = yield* session.create(
          account.id,
          request.headers.get("user-agent"),
        );

        return { account, token: fresh.token, profile };
      }).pipe(Effect.provide(Live), Effect.orDie),
    );

    return new Response(
      JSON.stringify({
        account: {
          id: created.account.id,
          displayName: created.account.displayName,
        },
        profile: created.profile,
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
