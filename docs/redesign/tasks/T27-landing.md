# T27 Landing page

**Phase:** 4 · **Depends on:** T25, T26 · **Reference:** `design/landing-desktop.png`, `design/landing-mobile.png` (and the 08b Landing board)

## Files

- `src/pages/Landing.tsx`, `src/components/landing/*`
- `src/components/SeoContent.tsx`, `src/lib/seo.ts`: update copy and meta for the new positioning

## Notes

- Nav and footer use `LogoLockup` (T25). The hero doesn't repeat the logo.

- Build the hero mosaic from the real `Tile` and `NowPlayingCard` components with fixture numbers (not images).
- Service pills read `/api/config`: enabled → *Available* (with a sign-in link), disabled → *Planned*.
- The CTA "Connect Spotify" becomes "Get started" with a service picker if more than one service is enabled; with only Spotify enabled it stays "Connect Spotify".
- "Explore a sample account" opens `/?sample=1`, the overview rendered from `src/lib/previewInsights.ts` fixture data in read-only mode, with a banner "Sample data. Sign in to see yours."
- Motion: hero tiles drift in staggered; bento cards fade up on scroll (DESIGN.md → Landing).
- Lighthouse on mobile: Performance ≥ 90, Accessibility 100, CLS < 0.05.

## Acceptance

- [ ] Matches the references at 1440, 768 and 390.
- [ ] Lighthouse report attached.
