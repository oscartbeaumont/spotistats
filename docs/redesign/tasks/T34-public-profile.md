# T34 Public profile page and sharing

**Phase:** 4 · **Depends on:** T23, T24, T26 · **Reference:** `design/profile-public-*.png`

## Files

- `src/pages/PublicProfile.tsx` (`/@:username`): SSR, using `PublicLayout`; display name, `@username`, avatar (if shown), period label, tiles for the enabled blocks, top artists, top tracks, and a footer CTA "Make your own on Spotistats"
- `src/components/ShareMenu.tsx`: Web Share API, else a menu (Copy link, X, Bluesky, Threads, Facebook, Reddit, WhatsApp, Email, Download image via `/api/me/card.png` for the owner)
- meta tags: `og:title` "{Display name} on Spotistats", `og:description` "{hours} hours, {listens} plays and top artists, updated live.", `og:image` `/@name/og.png?v=…`, `twitter:card` `summary_large_image`
- Share buttons also on the Overview (owner) and in Settings → Profile

## Acceptance

- [ ] Social preview validators (manual check: paste the URL into X, Bluesky and a Discord message) show the card. Screenshots in the PR.
- [ ] A private or unknown name → 404 page (same response for both).
