# T29 Overview page

**Phase:** 4 · **Depends on:** T07, T12, T26 · **Reference:** the 08b board (`design/overview-desktop.png`), `design/overview-mobile.png`

## Files

- `src/pages/Overview.tsx` (replaces `Profile.tsx`); components `KpiTiles`, `NowPlayingCard`, `DailyChart`, `HourChart`, `TopTracksTable`, `TopArtistsList`, `HeadlineSentence`
- reuse `src/components/WeeklyInsightsControls.tsx` logic for Week mode with the new `Segmented` styling
- empty, loading and error states (`StatsWelcome`, `LoadFailure`, `RefreshFailure` restyled)

## Headline sentence rules (`src/lib/headline.ts`, tested)

Pick the first template that applies and stays within 60 characters:

1. `"{hours} hours of music this {period}, mostly {topArtist} at {peakHour}."`
2. `"{hours} hours of music this {period}, mostly {topArtist}."`
3. `"A {louder|quieter} {period} than the last, and {topArtist} led it."` (when |delta| ≥ 10%)
4. `"{listens} plays this {period}."`

Fallbacks: no data → "Your listening history starts here."; history off → "Turn on history to see your month in numbers."

## Notes

- Ranges: Week (weekly navigator), 30 days, 6 months, Year, All time, Custom (date inputs in a sheet on mobile).
- KPI tiles: Listens (cobalt), Listening time (coral), Artists (lilac), Streak (butter), each with a delta against the previous equal period (the API returns both periods; add `previous` to the T07 insights response if it's missing).
- Now playing polls `/api/now-playing` every 15s while the tab is visible; it's hidden when nothing is playing (the grid reflows: the headline spans 4 columns).
- "Play your month" opens `/story?range=…`.
- Mobile: tiles 2×2, the charts full width, top tracks as a list, a sticky range control under the top bar.

## Acceptance

- [ ] Matches references at 1440, 768 and 390; all states captured in the cdp report (loading, empty, history off, error, sample).
- [ ] Motion: tile count-ups, bar growth, range retargeting, reduced motion verified.
