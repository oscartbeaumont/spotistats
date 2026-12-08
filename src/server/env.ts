import { Context, Layer } from "effect";

import type { JobHub } from "./jobs/JobHub";
import type { UpstreamLimiter } from "./limiter/UpstreamLimiter";
import type { UserStore } from "./userStore/UserStore";

/**
 * The Worker's bindings, in one place.
 *
 * This mirrors the `env` in `cloudflare.config.ts`; `pnpm cf-typegen` derives
 * the same shape as `Cloudflare.Env`, but naming it here lets server modules
 * take the bindings as an explicit dependency instead of reaching for the
 * global `env`. The one deliberate difference is the Durable Object
 * namespaces: a self-referencing binding is declared by Worker name, which
 * makes the generated type forget the class, so the stub's RPC surface is
 * spelled out below.
 */
export interface Env {
  /** Global data: accounts, identities, sessions, jobs (ARCHITECTURE §3). */
  readonly DB: D1Database;

  /** One instance per account, holding that account's plays (ARCHITECTURE §4). */
  readonly USER_STORE: DurableObjectNamespace<UserStore>;
  /** One instance per job, fanning progress out over WebSockets (§8). */
  readonly JOB_HUB: DurableObjectNamespace<JobHub>;
  /** One instance per music service, holding its rate limits and quotas (§6.4). */
  readonly UPSTREAM_LIMITER: DurableObjectNamespace<UpstreamLimiter>;

  readonly HISTORY_IMPORT: Workflow<unknown>;
  readonly TRANSFER: Workflow<unknown>;
  readonly BACKUP: Workflow<unknown>;
  readonly MERGE: Workflow<unknown>;
  readonly LEGACY_MIGRATION: Workflow<unknown>;
  readonly MIGRATE_USER: Workflow<unknown>;

  /** Uploads (7-day lifecycle) and backup archives (24-hour lifecycle). */
  readonly FILES: R2Bucket;

  /** The Flagship app; absent until P0.3 exists. */
  readonly FLAGS?: Flagship;

  /** Sync fan-out. The queue itself is named `spotistats`. */
  readonly SPOTISTATS_QUEUE: Queue<unknown>;

  /** The Spotify application's public client id. */
  readonly SPOTIFY_CLIENT_ID: string;
  /** `"on"` serves the maintenance page, `"off"` serves the app (T38). */
  readonly MAINTENANCE_MODE: string;
  /** The canonical origin: OAuth redirects and the CSRF check use it. */
  readonly PUBLIC_ORIGIN: string;

  /**
   * Development only. JSON `{ [flag]: boolean }` that replaces Flagship
   * evaluation, because miniflare support for it may lag (T02).
   */
  readonly FLAGS_OVERRIDE?: string;

  /**
   * Development only. `"on"` enables `POST /__dev/session`, the QA sign-in
   * that skips a provider's consent screen. Absent in production, where the
   * route does not exist at all.
   */
  readonly DEV_SESSION?: string;

  readonly TOKEN_ENCRYPTION_KEY: string;
  readonly ADMIN_TOKEN: string;
  readonly SPOTIFY_CLIENT_SECRET: string;
  readonly APPLE_TEAM_ID: string;
  readonly APPLE_KEY_ID: string;
  readonly APPLE_PRIVATE_KEY: string;
  readonly APPLE_CLIENT_ID: string;
  readonly APPLE_CLIENT_SECRET: string;
  readonly GOOGLE_CLIENT_ID: string;
  readonly GOOGLE_CLIENT_SECRET: string;
  readonly LASTFM_API_KEY: string;
  readonly LASTFM_SHARED_SECRET: string;
  readonly SOUNDCLOUD_CLIENT_ID: string;
  readonly SOUNDCLOUD_CLIENT_SECRET: string;
}

/** The Worker's bindings as an Effect service. */
export class CloudflareEnv extends Context.Service<CloudflareEnv, Env>()(
  "spotistats/CloudflareEnv",
) {}

/** Provides the Worker's bindings to a program under test or in the Worker. */
export const CloudflareEnvLive = (env: Env): Layer.Layer<CloudflareEnv> =>
  Layer.succeed(CloudflareEnv, env);
