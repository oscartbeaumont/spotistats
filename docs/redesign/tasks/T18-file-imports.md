# T18 File history imports

**Phase:** 2 · **Depends on:** T06, T09 · **Read:** ARCHITECTURE §7.4

## Goal

People upload their full history exports and see years of stats immediately.

## Files

- `src/client/imports/worker.ts`: Web Worker entry: streams the file, detects the format, emits normalised batches
- `src/client/imports/formats/spotifyExtended.ts`, `appleActivity.ts`, `youtubeTakeout.ts`, `archive.ts`, `genericCsv.ts`: each exports `detect(sample)` and `parse(stream) => AsyncIterable<HistoryPlay>`
- `src/client/imports/csv.ts`: small streaming CSV parser (quotes, escaped quotes, CRLF)
- `src/client/imports/run.ts`: orchestration: create job, post batches of 2,000 with retry, record the last acknowledged batch in IndexedDB for resume
- server: `POST /api/imports`, `POST /api/imports/:jobId/batches`, `POST /api/imports/:jobId/complete` (validate with Effect Schema, call `UserStore.ingest`, publish progress)
- tests with small fictional sample files in `src/client/imports/fixtures/`

## Steps

1. Spotify zips: use `jszip` (already a dependency) in the Worker to read each `Streaming_History_Audio_*.json` in turn; also accept the JSON files directly. Rules from ARCHITECTURE §7.4 (skip podcasts, `ms_played < 30000`; `ts` is end time).
2. Apple CSV: header-driven mapping; an unknown header set fails with `UnsupportedFormat` listing the headers found.
3. Takeout: filter `header == "YouTube Music"`; strip `"Watched "`; artist from `subtitles[0].name` minus " - Topic".
4. Generic CSV: return the headers to the UI for a mapping step (T31 builds the UI) and parse with the chosen mapping.
5. Each import job records the source (`file:spotify-extended` and so on) so "delete plays from this source" works per import type.
6. `sourcePlayId` is a stable hash of `(source, track key, played_at_ms)`, so re-uploading the same file inserts nothing.

## Acceptance

- [ ] Parser tests per format, including malformed rows (skipped and counted, not fatal) and the re-upload idempotency.
- [ ] A 100 MB synthetic Spotify export parses in the browser without the tab exceeding about 300 MB memory (manual check, note it in the PR).
