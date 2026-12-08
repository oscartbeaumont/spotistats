# T36 Motion and polish pass

**Phase:** 4 · **Depends on:** T27 to T35 · **Read:** DESIGN.md → Motion

## Work

1. Walk every page against the Motion catalogue and fill the gaps. Every entry in the catalogue must exist somewhere, or be explicitly dropped with a reason.
2. Check that every animation uses only `transform`/`opacity` (DevTools Performance panel: no layout or paint during hover, range changes or page transitions on a mid-range Android profile, 4x CPU throttling).
3. Check reduced motion everywhere.
4. Remove the dead CSS left in `src/app.css`.
5. Check: 200% text zoom, 320px width, keyboard-only pass, VoiceOver pass on iOS Safari for Overview, Transfer review and Settings.

## Acceptance

- [ ] A checklist in the PR covering every catalogue entry and every page.
- [ ] Performance trace screenshots for the overview range change and a page transition.
