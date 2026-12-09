import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { Api } from "~/api";

import { Flags, type FlagsSource } from "../flags";
import { Session } from "../session";

/**
 * `GET /api/config`.
 *
 * The targeting key is the account behind the request's session cookie, so a
 * flag turned on for one person is reported on that account's very next
 * request. A visitor without a session, or a lookup that fails, reads the
 * reserved `anonymous` key: config decorates a page, so it must never be the
 * reason the page fails. Flagship is evaluated in a fresh service per request,
 * and within a request `snapshot` reads each flag once.
 */
export const ConfigGroupLive = (source: FlagsSource) =>
  HttpApiBuilder.group(Api, "config", (handlers) =>
    handlers.handle("config", ({ request }) =>
      Effect.gen(function* () {
        const session = yield* Session;
        const resolved = yield* session
          .resolve(request)
          .pipe(Effect.catchTag("UpstreamError", () => Effect.succeed(null)));

        return yield* Effect.gen(function* () {
          const flags = yield* Flags;

          return yield* flags.snapshot();
        }).pipe(
          Effect.provide(
            Flags.layer(source, resolved?.account.id ?? "anonymous"),
          ),
        );
      }),
    ),
  );
