# T21 Backups and restore

**Phase:** 3 · **Depends on:** T20 · **Read:** ARCHITECTURE §7.3

## Files

- `src/api/archive.ts`: archive v1 schema (export it so the client importer in T18 can reuse it)
- `src/server/workflows/BackupWorkflow.ts`: stream the library into gzipped JSON in R2 (`CompressionStream('gzip')`), publish progress per playlist
- `POST /api/backups`, `GET /api/backups/:jobId/download`
- `POST /api/uploads` (multipart → R2 `uploads/`, max 100 MB; validates the archive header before accepting)
- the restore path: transfer source `{ type: 'archive', uploadId }` (reader implemented in T20's source abstraction)
- tests

## Steps

1. Backups are available for every enabled service with `libraryRead` (Last.fm: loved tracks only).
2. `include.history` adds the account's plays (all sources) from `UserStore.exportPlays`.
3. Download only works for the owning account, and only while the object exists. Once it's gone, return 410 with "This download has expired. Create a new backup."
4. Restore accepts Spotistats archives v1 only; a bad file → `InvalidArchive` with a reason.

## Acceptance

- [ ] Round trip in tests: backup from fake service A → archive → restore into fake service B gives the same playlists in the same order.
