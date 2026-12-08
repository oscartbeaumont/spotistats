# T32 Transfer wizard and job page

**Phase:** 4 · **Depends on:** T20, T26 · **Reference:** `design/transfer-*.png`, `job-progress-*.png`, `job-review-*.png`, `job-results-*.png`

## Wizard (`/library/transfer`)

1. **From:** connected services with `libraryRead`, or "A backup file".
2. **What:** playlists (searchable checklist with track counts), Liked songs, Saved albums, Followed artists. Items the target can't take are disabled with a reason.
3. **To:** connected services with `libraryWrite` (other than the source); "Connect another service" inline.
4. **Options:** "Add confident matches automatically and only ask me about the rest" (default on), a prefix for playlist names (optional).
5. **Start:** call `ensureWriteScopes`, then `POST /api/transfers`; 409 → "You already have 2 transfers running" with links to them.

## Job page (`/library/jobs/:id`)

- **Progress:** phase stepper (Reading → Matching → Review → Writing → Done), a big progress bar, live counters (Matched, Needs review, Not found), and a streaming list of recent matches. Copy: "You can close this tab. We'll keep going and show the results here."
- **Quota wait (YouTube):** "YouTube's daily limit reached. Continues at {time} your time."
- **Review:** tabs Needs review / Not found / Matched (collapsed). Each row: the source track (cover, title, artist, duration) on the left, the best candidate on the right with confidence %, and a "More options" sheet with the other candidates + manual search (`/api/catalog/search`) + Skip. Bulk actions: "Accept all suggestions", "Skip all not found". Sticky footer: "{n} left to review" and "Continue transfer". Keyboard: ↑/↓ to move, Enter to accept, S to skip.
- **Results:** summary tiles (Added, Skipped, Failed), per-playlist rows with "Open in <service>", "Download report", "Retry failed".
- Motion per DESIGN.md (progress easing, streaming list, resolve-row collapse, success spring).
- When a job finishes while the user is elsewhere: a toast plus a Library badge (`result_seen`).

## Acceptance

- [ ] cdp scenario with stubbed services covering every state above, on desktop and mobile, plus reload mid-job (state restored from the snapshot).
