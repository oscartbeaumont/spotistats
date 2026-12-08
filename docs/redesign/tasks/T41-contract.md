# T41 Contract: drop legacy tables and code

**Phase:** 5 · **Depends on:** T40 + 14 days with no rollback · **Read:** MIGRATION.md → After

## Files

- `migrations/00xx_drop_legacy.sql`
- delete: the legacy repositories and helpers left in `src/server/tracking.ts`, the migration workflows and admin endpoints, `scripts/legacy-fixture.ts`
- `cloudflare.config.ts`: remove the `LEGACY_MIGRATION` workflow exports (use the `cf/config` deleted-export form if Workflows need it), `ADMIN_TOKEN`

## Acceptance

- [ ] Oscar confirms in the PR that the 14 days have passed and no rollback is planned.
- [ ] `pnpm typecheck && pnpm lint && pnpm test` pass; no reference to `spotify_listens` remains.
