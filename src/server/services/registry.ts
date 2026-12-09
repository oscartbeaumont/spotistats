import { Context, Effect, Layer } from "effect";

import type { Capabilities, ServiceId } from "~/api";

import { Flags, SERVICE_IDS, serviceFlagKey } from "../flags";
import { capabilitiesOf } from "./capabilities";
import { ServiceDisabled, ServiceNotSupported } from "./errors";
import type { MusicService } from "./MusicService";

/**
 * Every music service this build knows about, behind the service flags.
 *
 * Callers ask for a service by id and get either the implementation or a
 * declared failure: a flag that is off (`ServiceDisabled`) or a build that
 * does not include the implementation yet (`ServiceNotSupported`). Nothing
 * else has to remember to check Flagship.
 */

export interface MusicServicesService {
  readonly get: (
    id: ServiceId,
  ) => Effect.Effect<MusicService, ServiceDisabled | ServiceNotSupported>;
  /** The services this build can actually offer right now, in contract order. */
  // oxlint-disable-next-line effecttsgo/lazy-effect -- the registry API is method-shaped, as T10 specifies
  readonly enabled: () => Effect.Effect<ReadonlyArray<ServiceId>>;
  /**
   * What a service can do. This answers for services that are flagged off or
   * not implemented yet, because the landing page describes what is planned
   * and the UI explains a disabled transfer target before a flag exists.
   */
  readonly capabilities: (id: ServiceId) => Capabilities;
}

const make = (
  services: readonly MusicService[],
): Effect.Effect<MusicServicesService, never, Flags> =>
  Effect.gen(function* () {
    const flags = yield* Flags;
    // Duplicate ids are a wiring mistake, but the last registration winning is
    // deterministic and keeps the layer constructor total.
    const byId = new Map(services.map((service) => [service.id, service]));

    const get = (
      id: ServiceId,
    ): Effect.Effect<MusicService, ServiceDisabled | ServiceNotSupported> =>
      Effect.gen(function* () {
        if (!(yield* flags.isEnabled(serviceFlagKey(id)))) {
          return yield* new ServiceDisabled({ service: id });
        }

        const service = byId.get(id);

        if (!service) {
          return yield* new ServiceNotSupported({
            service: id,
            capability: "this build",
          });
        }

        return service;
      });

    const enabled = (): Effect.Effect<ReadonlyArray<ServiceId>> =>
      Effect.gen(function* () {
        const states = yield* Effect.forEach(SERVICE_IDS, (id) =>
          Effect.map(flags.isEnabled(serviceFlagKey(id)), (on) => ({
            id,
            on: on && byId.has(id),
          })),
        );

        return states.flatMap(({ id, on }) => (on ? [id] : []));
      });

    const capabilities = (id: ServiceId): Capabilities =>
      byId.get(id)?.capabilities ?? capabilitiesOf(id);

    return { get, enabled, capabilities } satisfies MusicServicesService;
  });

// oxlint-disable-next-line effecttsgo/lazy-effect -- the registry API is method-shaped, as T10 specifies
export class MusicServices extends Context.Service<
  MusicServices,
  MusicServicesService
>()("spotistats/MusicServices") {
  static readonly make = make;

  /**
   * The registry is built once per request/job with the implementations the
   * Worker exports. Flags is read lazily through the service, so a flag change
   * is visible on the next `get` rather than frozen at layer construction.
   */
  static readonly layer = (
    services: readonly MusicService[],
  ): Layer.Layer<MusicServices, never, Flags> =>
    Layer.effect(this, this.make(services));
}
