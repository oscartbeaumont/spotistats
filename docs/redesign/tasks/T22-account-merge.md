# T22 Account merge

**Phase:** 3 · **Depends on:** T06, T11 · **Read:** ARCHITECTURE §5 (link outcome), decision table in PLAN.md

## Files

- `src/server/workflows/MergeAccountsWorkflow.ts`
- `POST /api/account/merge { offer }` (the signed offer from T11; the caller must be signed in as the surviving account A)
- tests

## Steps

1. Verify the offer signature, its expiry, and that the session account is A.
2. Workflow: copy B's plays into A (`B.exportPlays` pages → `A.ingest` with the original sources and `sourcePlayId`s, so dedupe applies), move B's identities to A, move B's jobs to A, delete B's sessions, mark B's username `held` (ARCHITECTURE §11), delete B's profile, call `B.deleteAll()`, delete account B.
3. Profile settings and username: A's win. If A has no username and B had one, move B's name to A instead of holding it.
4. Show progress through JobHub like any job (kind `merge`).

## Acceptance

- [ ] Tests: plays merged with dedupe; identities moved; B fully gone; the username rules applied; an expired or tampered offer is rejected.
