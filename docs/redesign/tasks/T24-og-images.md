# T24 OG and share card images

**Phase:** 3 · **Depends on:** T23, P0.1 · **Read:** ARCHITECTURE §11; reference `docs/redesign/design/og-card-user.png`, `og-card-site.png`

## Files

- `src/server/og/render.tsx`: the card as Satori JSX (plain objects or `@cf-wasm/og`'s JSX support), reproducing the reference: paper background, wordmark, display name and `@username`, colour tiles for listens/hours/streak, top 5 artists list; the logo is `LogoLockup` geometry from `docs/redesign/design/logo/logo-glyph.svg` + live Schibsted wordmark (Satori renders SVG paths)
- `src/server/og/fonts.ts`: load Schibsted Grotesk (400, 700) and JetBrains Mono (500) **TTF** files from bundled assets
- routes: `GET /og.png`, `GET /@:username/og.png`, `GET /api/me/card.png`
- `src/lib/seo.ts`: `siteImage` → `/og.png?v=<build hash>`; per-profile `og:image` with `?v=<summary_version>`
- tests: render a fixture summary to PNG and assert size and dimensions (snapshot by hash is too brittle; compare dimensions and non-empty output)

## Steps

1. Add `@cf-wasm/og` (check that it runs on Workers with the current compatibility date and the `nodejs_compat` flag). If it doesn't, use `satori` + `@resvg/resvg-wasm` directly with the WASM module imported as a Workers module.
2. Long names: truncate the display name to fit one line (measure with Satori's layout and fall back to a smaller size, then ellipsis).
3. Caching per ARCHITECTURE §11; the user card 302s to the current `v` when the requested `v` is stale.
4. Remove `public/assets/og.png`.

## Acceptance

- [ ] `curl -I` shows the right cache headers for each route.
- [ ] The image matches the reference closely (attach it to the PR).
- [ ] Rendering takes under 500ms warm.
