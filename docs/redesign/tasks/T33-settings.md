# T33 Settings

**Phase:** 4 · **Depends on:** T11, T23, T26 · **Reference:** `design/settings-*.png`, `disconnect-dialog.png`; replaces `src/pages/Account.tsx`

## Sections

- **Profile** (`/settings/profile`): display name, avatar toggle, username claim with live availability and validation messages (map every reason from `validateUsername` to friendly copy), public toggle, the block toggles (totals, top artists, top tracks), period, a live preview of the public card, Copy link / Share. Hidden when `feature-public-profiles` is off.
- **Connections** (`/settings/connections`): a card per service (enabled flags only, plus any already-linked identity even if its flag is off, shown as "Paused"). Shows status (Connected, Needs reconnect, Paused), history sync switch (with today's consent copy adapted), last sync, permissions ("Read only" / "Can create playlists" + "Allow"), Reconnect, Disconnect. The disconnect dialog: "Keep history from {service}" (default) vs "Also delete {n} plays from {service}". You can't disconnect the last remaining identity (explain why: it's how you sign in).
- **Data** (`/settings/data`): export plays, delete account (type your username or "delete" to confirm; explains that it deletes everything immediately and frees the username after 30 days).

## Acceptance

- [ ] Ports the behaviours tested in `.cdp/qa-account.ts` (rename to `qa-settings.ts`), plus the new flows.
