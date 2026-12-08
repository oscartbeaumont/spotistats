# T31 Library hub

**Phase:** 4 · **Depends on:** T18, T21, T26 · **Reference:** `design/library-*.png`; replaces `src/pages/Export.tsx`

## Sections

1. **Transfer**: start a transfer (hidden when `feature-transfers` is off) → `/library/transfer`.
2. **Back up a service**: pick a service and what to include → a job → a download button (24h expiry notice).
3. **Restore**: upload a Spotistats archive → choose the target → a transfer job.
4. **Import history**: Spotify extended history, Apple Music activity, YouTube Takeout, CSV/JSON (a mapping step for generic CSV), each with "How to get this file" instructions (short, with links to each service's privacy export page), and Last.fm backfill status when Last.fm is connected.
5. **Export your plays**: JSON/CSV of all plays (today's export, now from UserStore).
6. **Recent jobs**: a list with status chips; a running job shows live progress inline.

## Acceptance

- [ ] cdp scenarios: backup → download; import a small fixture file with progress; restore an upload → job created.
