# Guide for implementation agents

You are implementing one task from `docs/redesign/tasks/`. These rules apply to every task.

## Before you write code

1. Read `AGENTS.md` at the repo root, then `docs/redesign/PLAN.md`, then the sections of `ARCHITECTURE.md` and `DESIGN.md` your task links to, then your task file.
2. For UI work, follow the ui-sdk skill and read `node_modules/@ui-sdk/solid/docs/llms.txt` (required by `AGENTS.md`).
3. Look at the reference screenshots your task names in `docs/redesign/design/`. Match them; do not redesign.
4. Read the existing code your task replaces. Reuse its tested logic (Spotify schemas, insights SQL, week maths, story logic) instead of rewriting it.

## Stack you must use

- **Solid 2** with `@solidjs/router`, `@solidjs/web`, `@solidjs/meta`. Not React.
- **Effect 4** on the server and for client data access. Follow the existing patterns:
  - services: `src/server/tracking.ts` (how a service is defined and provided)
  - HTTP API: `src/api/index.ts` (contract) and `src/server/api.ts` (handlers)
  - declared errors: `Schema.TaggedError` as in `src/api/index.ts`
  - SQL: `effect/sql` `SqlClient` as in `src/server/insights.ts`; tests use `src/server/sqliteD1.ts`
- **Tailwind CSS 4** with the tokens from `src/styles/tokens.css` (created in T25). No hard-coded colours outside tokens.
- **ui-sdk** (`@ui-sdk/solid`) for interactive primitives: dialogs, menus, tabs, segmented controls, toasts, switches, comboboxes.
- **Cloudflare**: Workers, D1, Durable Objects (SQLite storage), Workflows, Queues, R2 and Flagship, configured in `cloudflare.config.ts` through `cf/config`.
- Tooling: `pnpm`, `vitest`, `oxlint`, `tsc` (TypeScript 7).

## Rules

- Stay inside your task's file list. If you must touch another file, keep the change minimal and say why in the PR.
- Never run `cf deploy`, anything with `--remote`, or anything that touches production. Never print, log or commit secrets.
- Every upstream service call goes through its Effect service and the `UpstreamLimiter` (T08). Never call `fetch` to a music API from a page or handler directly.
- Never store raw upstream payloads. Store the normalised fields in `ARCHITECTURE.md`.
- Every failure is a declared, typed error. No `throw`, no `any`, no swallowed errors.
- Respect `prefers-reduced-motion` in every animation you add (see `DESIGN.md` → Motion).
- Every screen must work at 390px wide, at 200% text zoom and with keyboard only.
- Write comments that explain *why*, not *what*. Match the existing comment style.

## Definition of done

All of these pass locally:

```bash
pnpm typecheck
pnpm lint
pnpm test
```

Plus:

- New pure logic has vitest tests next to it (`*.test.ts`).
- UI tasks add or update a `.cdp/` scenario using the fictional fixtures in `.cdp/fixtures.ts`, run it against `pnpm dev`, and attach the report screenshots to the PR. Desktop (1440) **and** mobile (390) for every page.
- The task's own acceptance criteria are checked off in the PR description.

## When something is unclear

Stop and write down the question, what you found and the options you see. Do not guess at product behaviour, data retention, privacy or anything user-visible.