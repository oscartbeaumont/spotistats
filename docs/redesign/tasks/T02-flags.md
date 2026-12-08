# T02 Flags service and `/api/config`

**Phase:** 1 · **Depends on:** T01 · **Read:** ARCHITECTURE §9

## Goal

One place decides whether a service or feature is on, per request and per account.

## Files

- `src/server/flags.ts` (new): `Flags` Effect service; `FlagKey` union; defaults table; `FLAGS_OVERRIDE` support
- `src/api/index.ts`: `ConfigGroup` with `GET /api/config`
- `src/server/api.ts` (or a new `src/server/handlers/config.ts`)
- `src/server/flags.test.ts`

## Steps

1. `Flags.isEnabled(key)` evaluates `env.FLAGS.getBooleanValue(key, default, { targetingKey })`, caches it per request, and falls back to the default on any error (log it once).
2. `Flags.snapshot()` returns every flag, for `/api/config` and SSR.
3. If `FLAGS_OVERRIDE` is set (dev only), parse it as `{ [key]: boolean }` and use it instead of the binding.
4. `/api/config` returns `{ services: Record<ServiceId, { enabled: boolean }>, features: Record<FeatureKey, boolean> }`. T10 adds capabilities.
5. Remove the PostHog-based `discoveryFlag` from `src/client/features.ts` (Discover is gone; see T26).

## Acceptance

- [ ] Tests cover defaults, overrides, binding errors falling back to defaults, and per-request caching.
- [ ] `curl localhost:5173/api/config` returns the shape above.
