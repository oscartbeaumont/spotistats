import { bindings, defineConfig, exports, triggers } from "cf/config";

/** The Worker name, used for the bindings that point a Worker at itself. */
const WORKER_NAME = "spotistats";

/**
 * The Flagship app `spotistats` (P0.3). It carries the eight flags from
 * ARCHITECTURE §9 at their documented defaults, so a targetable flag can be
 * changed from the dashboard without a redeploy. Development reads
 * `FLAGS_OVERRIDE` instead, because miniflare support for Flagship may lag
 * (T02).
 */
const FLAGSHIP_APP_ID = "ea610ba2-a1d5-45b8-9657-8a2e89387521";

/** Workflow names are account-wide, so they carry the Worker's name too. */
const workflowName = (name: string) => `${WORKER_NAME}-${name}`;

/** Everything the Worker can reach, plus the secrets Oscar sets in P0.4. */
const env = {
  // The browser no longer talks to Spotify; only the Worker holds the
  // credentials now.
  SPOTIFY_CLIENT_ID: bindings.text<string>("1107a25b98c041bb90c9063553e5f1a8"),
  // The cutover switch: `off`, `on`, or `allow:<ip>[,<ip>]` to let an operator
  // through while everyone else sees the holding page. Typed as a plain string
  // so flipping it needs no code change, only a redeploy.
  MAINTENANCE_MODE: bindings.text<string>("off"),
  // The rebuild banner on the current UI. Empty hides it; changing the text
  // shows it again to everyone who dismissed the old one.
  ANNOUNCEMENT: bindings.text<string>(""),
  PUBLIC_ORIGIN: bindings.text<string>("https://spotistats.otbeaumont.me"),

  TOKEN_ENCRYPTION_KEY: bindings.secret(),
  ADMIN_TOKEN: bindings.secret(),
  SPOTIFY_CLIENT_SECRET: bindings.secret(),
  APPLE_TEAM_ID: bindings.secret(),
  APPLE_KEY_ID: bindings.secret(),
  APPLE_PRIVATE_KEY: bindings.secret(),
  APPLE_CLIENT_ID: bindings.secret(),
  APPLE_CLIENT_SECRET: bindings.secret(),
  GOOGLE_CLIENT_ID: bindings.secret(),
  GOOGLE_CLIENT_SECRET: bindings.secret(),
  LASTFM_API_KEY: bindings.secret(),
  LASTFM_SHARED_SECRET: bindings.secret(),
  SOUNDCLOUD_CLIENT_ID: bindings.secret(),
  SOUNDCLOUD_CLIENT_SECRET: bindings.secret(),

  DB: bindings.d1({
    name: "spotistats",
    id: "7529dabd-7b6d-42f6-ac94-ddc3db1332ab",
  }),
  USER_STORE: bindings.durableObject({
    worker: WORKER_NAME,
    exportName: "UserStore",
  }),
  JOB_HUB: bindings.durableObject({
    worker: WORKER_NAME,
    exportName: "JobHub",
  }),
  UPSTREAM_LIMITER: bindings.durableObject({
    worker: WORKER_NAME,
    exportName: "UpstreamLimiter",
  }),
  HISTORY_IMPORT: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "HistoryImportWorkflow",
    name: workflowName("history-import"),
  }),
  TRANSFER: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "TransferWorkflow",
    name: workflowName("transfer"),
  }),
  BACKUP: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "BackupWorkflow",
    name: workflowName("backup"),
  }),
  MERGE: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "MergeAccountsWorkflow",
    name: workflowName("merge-accounts"),
  }),
  LEGACY_MIGRATION: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "LegacyMigrationWorkflow",
    name: workflowName("legacy-migration"),
  }),
  MIGRATE_USER: bindings.workflow({
    worker: WORKER_NAME,
    exportName: "MigrateUserWorkflow",
    name: workflowName("migrate-user"),
  }),
  FILES: bindings.r2({ name: "spotistats-files" }),
  FLAGS: bindings.flagship({ id: FLAGSHIP_APP_ID }),
  SPOTISTATS_QUEUE: bindings.queue({
    name: "spotistats",
  }),
};

export default defineConfig(({ isPreview, mode }) => ({
  accountId: "f8b7c4b3e3ed4fb3d04a4264e21dd18e",
  worker: {
    name: WORKER_NAME,
    compatibilityDate: "2026-04-24",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/server/index.ts",
    observability: {
      enabled: true,
    },
    domains: ["spotistats.otbeaumont.me"],
    // Pull request previews get their own versioned `workers.dev` URL.
    previewUrls: true,
    // Worker Previews reject the `triggers` field, so the scheduled sync and the
    // queue consumer exist only on the production Worker. A preview still gets
    // the queue producer binding below, so uploads from it keep working.
    triggers: isPreview
      ? []
      : [
          triggers.scheduled({
            schedule: "*/15 * * * *",
          }),
          // Daily housekeeping: token expiry checks, username releases and job
          // cleanup. It runs off the quarter-hour so the two cron handlers never
          // compete for the same invocation.
          triggers.scheduled({
            schedule: "17 3 * * *",
          }),
          triggers.queue({
            maxBatchSize: 10,
            maxBatchTimeout: 30,
            name: "spotistats",
          }),
        ],
    // Every class the Worker binds below, so `cf deploy` provisions it. Workflow
    // steps hold large library pages, and the default cap is too low for them.
    exports: {
      UserStore: exports.durableObject({ storage: "sqlite" }),
      JobHub: exports.durableObject({ storage: "sqlite" }),
      UpstreamLimiter: exports.durableObject({ storage: "sqlite" }),
      HistoryImportWorkflow: exports.workflow({
        name: workflowName("history-import"),
        limits: { steps: 10_000 },
      }),
      TransferWorkflow: exports.workflow({
        name: workflowName("transfer"),
        limits: { steps: 10_000 },
      }),
      BackupWorkflow: exports.workflow({
        name: workflowName("backup"),
        limits: { steps: 10_000 },
      }),
      MergeAccountsWorkflow: exports.workflow({
        name: workflowName("merge-accounts"),
        limits: { steps: 10_000 },
      }),
      LegacyMigrationWorkflow: exports.workflow({
        name: workflowName("legacy-migration"),
        limits: { steps: 10_000 },
      }),
      MigrateUserWorkflow: exports.workflow({
        name: workflowName("migrate-user"),
        limits: { steps: 10_000 },
      }),
    },
    // Development only: miniflare support for Flagship may lag, and the tests
    // inject their own layer, so local runs read an override instead (T02). It
    // is absent from production so a stale override can never ship.
    //
    // A preview is not development even when it is built with the default
    // mode: `cf previews deploy` evaluates the config as "development" unless
    // CI passes `--mode production`, and a preview shares the production D1
    // database. The `!isPreview` guard keeps the local flag override and the
    // dev sign-in secret out of it either way.
    //
    // Public profiles are the one opt-in feature a local run needs: their page
    // is server-rendered, so a browser scenario cannot stub it at the network
    // boundary, and T33/T34 need the real username and summary flow. Production
    // keeps the documented default (off) until launch.
    env:
      mode === "development" && !isPreview
        ? {
            ...env,
            // A local run can turn any flag on for QA without editing this
            // file: `FLAGS_OVERRIDE='{"feature-transfers":true}' pnpm dev`.
            // The default keeps public profiles on locally, because their page
            // is server-rendered and a browser scenario cannot stub it; the
            // production default stays off.
            FLAGS_OVERRIDE: bindings.text<string>(
              process.env.FLAGS_OVERRIDE ??
                JSON.stringify({ "feature-public-profiles": true }),
            ),
            // The QA sign-in route (POST /__dev/session). Declared as a
            // secret so a local `.dev.vars` supplies it: a text default is
            // not overridden there, and this value must never reach a
            // deployment. The handler still requires the exact value "on",
            // so an ordinary dev run leaves the route absent.
            DEV_SESSION: bindings.secret(),
          }
        : env,
  },
}));
