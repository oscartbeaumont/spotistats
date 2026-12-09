import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { Api } from "~/api";

import { Flags, type FlagsSource } from "../flags";

/**
 * `GET /api/config`.
 *
 * Flagship is evaluated in a fresh service per request, for the reserved
 * `anonymous` targeting key until sessions exist (T05). A change in Flagship
 * is therefore visible on the next request, and two requests never share a
 * cached answer; within a request, `snapshot` reads each flag once.
 */
export const ConfigGroupLive = (source: FlagsSource) =>
  HttpApiBuilder.group(Api, "config", (handlers) =>
    handlers.handle("config", () =>
      Effect.suspend(() =>
        Effect.gen(function* () {
          const flags = yield* Flags;

          return yield* flags.snapshot();
        }).pipe(Effect.provide(Flags.layer(source))),
      ),
    ),
  );
