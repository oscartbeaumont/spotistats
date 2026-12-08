# T35 Story, legal pages and 404

**Phase:** 4 · **Depends on:** T26 · **Reference:** `design/story-*.png`, `legal-*.png`, `404-*.png`

## Notes

- Story: keep the logic in `src/lib/story.ts` and `storyNav.ts` (and their tests); restyle the slides with tiles and the new palette; the progress segments and controls use the new components. It reads `/api/stats/*`.
- Privacy policy (`/privacy`): rewrite for the new reality: accounts, the services and what's read from each, file imports processed in the browser, per-user storage, public profiles (opt-in), backups kept 24h, uploads 7 days, no AI, deletion. Add the YouTube API Services disclosures (link to the YouTube Terms of Service and Google Privacy Policy, how to revoke at `https://myaccount.google.com/permissions`) required by #120. **Oscar must review the final text before cutover.**
- Security (`/security`): update for sessions and token encryption.
- **New** `/terms`: simple terms of use (needed for Google OAuth verification). Oscar reviews.
- 404: friendly, with links home and to sign in.

## Acceptance

- [ ] Story tests still pass; the cdp story scenario is updated.
- [ ] The legal text is marked "DRAFT, needs Oscar's review" in the PR description.
