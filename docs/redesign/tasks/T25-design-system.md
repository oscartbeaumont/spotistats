# T25 Design system, tokens and motion primitives

**Phase:** 4 · **Depends on:** P0.1 · **Read:** DESIGN.md (all), AGENT_GUIDE (ui-sdk rules)

## Files

- `src/styles/tokens.css` (tokens from DESIGN.md), imported from `src/app.css`; strip `src/app.css` of the old brutalist styles as pages move over (finish in T36)
- fonts: self-hosted Schibsted Grotesk and JetBrains Mono; preload links in `src/Document.tsx`
- `src/ui/`: `Button` (primary cobalt, secondary white, ghost, danger; sizes; loading state), `Tile`, `Card`, `Segmented` (wraps ui-sdk if it has a segmented/radio group), `Delta`, `Sparkline`, `Bars`, `Avatar`, `ServiceIcon`, `Skeleton`, `ProgressBar`, `Sheet`, `Toast` setup, `Switch`, `TextField`, `Dialog`
- `src/lib/motion.ts`: extend with the tokens and helpers from DESIGN.md → Motion; add the `motion` dependency
- `src/styles/motion.css`: keyframes, `@starting-style` entrance utilities (`.enter`, `--i` for stagger), hover/press utilities, reduced-motion overrides, `::view-transition-*` rules
- **logo** (assets in `docs/redesign/design/logo/`, rules in DESIGN.md → Logo):
  - copy `favicon.ico`, `favicon.svg`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png` into `public/`; delete `public/assets/logo-256.png` (and `public/assets/og.png` once T24 lands)
  - `src/Document.tsx`: `<link rel="icon" href="/favicon.ico" sizes="48x48">`, `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`, `<link rel="apple-touch-icon" href="/apple-touch-icon.png">`, `<meta name="theme-color" content="#F4F1EA">` (remove the `?v=2` favicon link)
  - `public/manifest.webmanifest`: `theme_color` and `background_color` `#F4F1EA`; icons `icon-192.png` and `icon-512.png` (`purpose: "any"`) and `icon-maskable-512.png` (`purpose: "maskable"`)
  - `src/ui/Logo.tsx`: `<LogoGlyph size tile? mono?>` (inline SVG from `logo-glyph.svg`, optional paper tile) and `<LogoLockup tone="paper"|"ink">` (glyph + live-text wordmark)
  - `README.md`: replace the old logo image with `docs/redesign/design/logo/logo-lockup@2x.png`
- a `/__ui` dev-only route showing every component in every state (excluded from production routes and the sitemap)

## Acceptance

- [ ] The `/__ui` page matches the design references at 1440 and 390, with screenshots in the PR.
- [ ] Every component works with the keyboard, has visible focus (2px cobalt outline, 2px offset) and the right ARIA (ui-sdk where possible).
- [ ] With reduced motion on, no component moves.
- [ ] No Spotify logo or Spotify-green asset remains in `public/` or `src/` (`grep -ri 1db954` finds nothing).
- [ ] The favicon shows in Chrome and Safari tabs (light and dark), and "Add to Home Screen" on iOS shows the apple-touch icon. Screenshots in the PR.
- [ ] Lighthouse's PWA icon checks pass (maskable icon present).
