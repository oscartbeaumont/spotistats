# T30 Top music page

**Phase:** 4 · **Depends on:** T07, T12, T26 · **Reference:** `design/top-*.png`; replaces `src/pages/Favourites.tsx`

## Notes

- Tabs: Tracks / Artists / Albums (`/top/:kind`). Range: 4 weeks / 6 months / 1 year / All time.
- Source selector: "Your history" (always, from UserStore), "Spotify's ranking" (if Spotify is connected), "Last.fm's ranking" (if connected). Explain the difference in one line under the selector.
- Keep the keyboard shortcuts from today (j/k, Enter, 1/2/3, t) but surface them only in a "Keyboard shortcuts" help popover (`?`), not on the page.
- Infinite list with paging as today (`src/lib/paging.ts`); rows animate in with stagger only on the first page.
- Each row: rank, cover, title, artist, plays (history source) or nothing (ranking sources), and an "Open in <service>" action.

## Acceptance

- [ ] Ported tests from `.cdp/qa-favourites.ts` cover the new page (rename the scenario to `qa-top.ts`).
