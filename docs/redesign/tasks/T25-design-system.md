# T25 Design system, tokens and motion primitives

**Phase:** 4 · **Depends on:** P0.1 · **Read:** DESIGN.md (all), AGENT_GUIDE (ui-sdk rules)

## Files

- `src/styles/tokens.css` (tokens from DESIGN.md), imported from `src/app.css`; strip `src/app.css` of the old brutalist styles as pages move over (finish in T36)
- fonts: self-hosted Schibsted Grotesk and JetBrains Mono; preload links in `src/Document.tsx`
- `src/ui/`: `Button` (primary cobalt, secondary white, ghost, danger; sizes; loading state), `Tile`, `Card`, `Segmented` (wraps ui-sdk if it has a segmented/radio group), `Delta`, `Sparkline`, `Bars`, `Avatar`, `ServiceIcon`, `Skeleton`, `ProgressBar`, `Sheet`, `Toast` setup, `Switch`, `TextField`, `Dialog`
- `src/lib/motion.ts`: extend with the tokens and helpers from DESIGN.md → Motion; add the `motion` dependency
- `src/styles/motion.css`: keyframes, `@starting-style` entrance utilities (`.enter`, `--i` for stagger), hover/press utilities, reduced-motion overrides, `::view-transition-*` rules
- **logo:** replace `public/favicon.ico`, delete `public/assets/logo-256.png`, add the P0.1 logo set to `public/`, update `public/manifest.webmanifest` and `src/Document.tsx` icon links
- a `/__ui` dev-only route showing every component in every state (excluded from production routes and the sitemap)

## Acceptance

- [ ] The `/__ui` page matches the design references at 1440 and 390, with screenshots in the PR.
- [ ] Every component works with the keyboard, has visible focus (2px cobalt outline, 2px offset) and the right ARIA (ui-sdk where possible).
- [ ] With reduced motion on, no component moves.
- [ ] No Spotify logo or Spotify-green asset remains in `public/` or `src/`.
