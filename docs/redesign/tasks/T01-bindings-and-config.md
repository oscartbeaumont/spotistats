# T01 Bindings, exports and typed env

**Phase:** 1 · **Depends on:** none · **Read:** ARCHITECTURE §2

## Goal

Declare every Cloudflare resource the rebuild needs, export empty Durable Object and Workflow classes, and give the server one typed `Env`.

## Files

- `cloudflare.config.ts`
- `src/server/index.ts` (worker entry: add class exports)
- `src/server/env.ts` (new): `Env` type and an Effect `CloudflareEnv` service
- `src/server/userStore/UserStore.ts`, `src/server/jobs/JobHub.ts`, `src/server/limiter/UpstreamLimiter.ts` (stub classes extending `DurableObject`)
- `src/server/workflows/*.ts` (stub classes extending `WorkflowEntrypoint`): `HistoryImportWorkflow`, `TransferWorkflow`, `BackupWorkflow`, `MergeAccountsWorkflow`, `LegacyMigrationWorkflow`, `MigrateUserWorkflow` (each with its binding from ARCHITECTURE §2)
- `src/env.d.ts`, `src/virtual.d.ts` if types need it

## Steps

1. Read `node_modules/.pnpm/@cloudflare+config@1.0.0-rc.5/node_modules/@cloudflare/config/dist/public-*.d.mts` for the exact option names of `bindings.durableObject`, `bindings.workflow`, `bindings.r2`, `bindings.flagship` and `exports.durableObject({ storage: "sqlite" })` / `exports.workflow({ name, limits: { steps: 10000 } })`. Use them exactly.
2. Add the bindings from the ARCHITECTURE §2 table. Rename `SPOTIFY_SYNC_QUEUE` to `SPOTISTATS_QUEUE` (same queue name `spotistats`), replace `VITE_SPOTIFY_CLIENT_ID` with `SPOTIFY_CLIENT_ID`, and add `MAINTENANCE_MODE` (default `off`), `PUBLIC_ORIGIN` and, in dev only, `FLAGS_OVERRIDE`.
3. Add the daily cron `17 3 * * *` next to the existing 15-minute cron (production only, as today).
4. Declare secrets with `bindings.secret()` (they are set by Oscar).
5. Export the stub classes from the worker entry so `cf dev` boots.
6. Run `pnpm cf-typegen` and make `Env` match.

## Acceptance

- [ ] `pnpm dev` boots with no binding errors; the stub Durable Objects can be reached from a temporary test route (remove it before the PR).
- [ ] `pnpm typecheck && pnpm lint && pnpm test` pass.
- [ ] The preview config still has no triggers.
