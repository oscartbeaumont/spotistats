import { Context, Effect, Layer, Ref } from "effect";

import { FeatureKey, type Config, ServiceId } from "~/api";

import { capabilitiesOf } from "./services/capabilities";

/**
 * Cloudflare Flagship flags (ARCHITECTURE §9).
 *
 * One place decides whether a service or a feature is on. Every decision is
 * made for a targeting key, so a flag can be turned on for one account before
 * it is turned on for everyone, and the answer is cached for the request: a
 * page that reads a flag twice, or through `snapshot`, asks Flagship once.
 */

/**
 * The music services still behind a flag. Spotify is launched and has no flag;
 * each remaining service leaves this list when it launches.
 */
export const FLAGGED_SERVICE_IDS = [
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
] as const satisfies readonly ServiceId[];

export type FlaggedServiceId = (typeof FLAGGED_SERVICE_IDS)[number];

/** The flag that releases a music service, derived so the two cannot drift. */
export const serviceFlagKey = (
  service: FlaggedServiceId,
): `service-${FlaggedServiceId}` => `service-${service}`;

export type ServiceFlagKey = ReturnType<typeof serviceFlagKey>;

/** Every music service, in the order the contract lists them. */
export const SERVICE_IDS = ServiceId.literals;

/** The features that are not scoped to one music service. */
export const FEATURE_KEYS = FeatureKey.literals;

export type FlagKey = ServiceFlagKey | FeatureKey;

/**
 * Whether a service is still behind a flag. Spotify is launched, so it has no
 * flag; a service leaves this list as it launches.
 */
const flaggedServiceIds: readonly ServiceId[] = FLAGGED_SERVICE_IDS;

export const isFlaggedService = (id: ServiceId): id is FlaggedServiceId =>
  flaggedServiceIds.includes(id);

/**
 * What each flag is worth when Flagship cannot answer. A missing binding, an
 * evaluation error and a flag that was never created all resolve here, so the
 * Worker still serves a coherent app with Flagship offline. Only imports are
 * on before launch; the other services and features are dark.
 */
export const FLAG_DEFAULTS = {
  "service-apple-music": false,
  "service-youtube-music": false,
  "service-lastfm": false,
  "service-soundcloud": false,
  "feature-transfers": false,
  "feature-public-profiles": false,
} as const satisfies Record<FlagKey, boolean>;

/** Every flag, in the order `snapshot` reports it. */
export const FLAG_KEYS: readonly FlagKey[] = [
  ...FLAGGED_SERVICE_IDS.map(serviceFlagKey),
  ...FEATURE_KEYS,
];

/**
 * The bindings Flagship needs. Structural rather than `Env` so a test can pass
 * a faithful double, and so the service cannot reach for any other binding.
 */
export interface FlagsSource {
  /** The Flagship app; absent until P0.3 creates it. */
  readonly FLAGS?: Pick<Flagship, "getBooleanValue">;
  /** Development only: JSON `{ [flag]: boolean }` that replaces Flagship. */
  readonly FLAGS_OVERRIDE?: string;
}

export interface FlagsService {
  /** Whether `key` is on for this request's targeting key. */
  readonly isEnabled: (key: FlagKey) => Effect.Effect<boolean>;
  /**
   * Whether a service may be used. A launched service has no flag and is
   * always on; a flagged one asks Flagship.
   */
  readonly isServiceEnabled: (id: ServiceId) => Effect.Effect<boolean>;
  /** Every flag, for `GET /api/config` and server rendering. */
  readonly snapshot: () => Effect.Effect<Config>;
}

/**
 * A value `JSON.parse` can produce. Naming it keeps the override reader free
 * of `unknown` dictionaries, so each entry is narrowed before it is trusted.
 */
type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

const isJsonObject = (
  value: unknown,
): value is { readonly [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads the development override. Entries that are not booleans are ignored
 * rather than treated as `false`, so a typo in the override cannot silently
 * switch a working service off. Invalid JSON ignores the whole override and
 * falls back to Flagship, which is what an unset override does.
 */
const readOverride = (raw: string | undefined): ReadonlyMap<FlagKey, boolean> => {
  if (!raw) return new Map();

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Map();
  }

  if (!isJsonObject(parsed)) return new Map();

  return new Map(
    FLAG_KEYS.flatMap((key) => {
      const value = parsed[key];

      return typeof value === "boolean" ? [[key, value] as const] : [];
    }),
  );
};

const make = (source: FlagsSource, targetingKey: string) =>
  Effect.gen(function* () {
    const overrides = readOverride(source.FLAGS_OVERRIDE);
    const cache = yield* Ref.make(new Map<FlagKey, boolean>());
    // One warning per request: `snapshot` evaluates every flag, and a broken
    // binding would otherwise print eight identical lines.
    const warned = yield* Ref.make(false);

    const defaultValue = (key: FlagKey) => FLAG_DEFAULTS[key];

    const evaluate = (key: FlagKey): Effect.Effect<boolean> => {
      const overridden = overrides.get(key);
      if (overridden !== undefined) return Effect.succeed(overridden);

      const flags = source.FLAGS;
      // A binding that was not provisioned must not turn the app off: the
      // defaults are the same answer every render in that environment.
      if (!flags) return Effect.succeed(defaultValue(key));

      // A rejected evaluation is a defect, which the fallback below catches;
      // Flagship failures are not part of the request's error channel.
      return Effect.promise(() =>
        flags.getBooleanValue(key, defaultValue(key), { targetingKey }),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            const alreadyWarned = yield* Ref.getAndSet(warned, true);

            if (!alreadyWarned) {
              console.warn(
                `Flagship could not evaluate "${key}" (targeting "${targetingKey}"); using flag defaults for this request.`,
                cause,
              );
            }

            return defaultValue(key);
          }),
        ),
      );
    };

    const isEnabled = (key: FlagKey): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const cached = (yield* Ref.get(cache)).get(key);
        if (cached !== undefined) return cached;

        const enabled = yield* evaluate(key);

        yield* Ref.update(cache, (entries) => new Map(entries).set(key, enabled));

        return enabled;
      });

    const isServiceEnabled = (id: ServiceId): Effect.Effect<boolean> =>
      isFlaggedService(id)
        ? isEnabled(serviceFlagKey(id))
        : Effect.succeed(true);

    const snapshot = (): Effect.Effect<Config> =>
      Effect.gen(function* () {
        // A disabled service still carries its capabilities: the landing page
        // says what is planned and the UI explains a disabled transfer target.
        const services = yield* Effect.forEach(SERVICE_IDS, (id) =>
          Effect.map(isServiceEnabled(id), (enabled) => [
            id,
            { enabled, capabilities: capabilitiesOf(id) },
          ] as const),
        );
        const features = yield* Effect.forEach(FEATURE_KEYS, (key) =>
          Effect.map(isEnabled(key), (enabled) => [key, enabled] as const),
        );

        // `Object.fromEntries` loses the literal keys; the maps above are built
        // from exactly the contract's lists, so the shape is the contract's.
        return {
          services: Object.fromEntries(services) as Config["services"],
          features: Object.fromEntries(features) as Config["features"],
        };
      });

    return { isEnabled, isServiceEnabled, snapshot } satisfies FlagsService;
  });

export class Flags extends Context.Service<Flags, FlagsService>()(
  "spotistats/Flags",
) {
  /**
   * Evaluates Flagship for one targeting key with a request-scoped cache. The
   * account id is the targeting key once sessions exist (T05); anonymous pages
   * share the reserved `anonymous` key.
   */
  static readonly make = make;

  static readonly layer = (source: FlagsSource, targetingKey = "anonymous") =>
    Layer.effect(this, this.make(source, targetingKey));
}
