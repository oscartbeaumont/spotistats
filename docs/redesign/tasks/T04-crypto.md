# T04 Crypto utilities

**Phase:** 1 · **Depends on:** none · **Read:** ARCHITECTURE §10

## Files

- `src/server/crypto.ts`: `encryptToken`, `decryptToken` (AES-256-GCM, `v1.<iv>.<ct>` base64url), `sha256Hex`, `randomToken(bytes)`, `hmacSign`/`hmacVerify` (for merge offers)
- `src/lib/ulid.ts`: monotonic ULID
- tests for both

## Steps

1. Use only WebCrypto (`crypto.subtle`); no Node crypto.
2. Import the key once per isolate from `TOKEN_ENCRYPTION_KEY` (base64, 32 bytes). Fail with a declared `CryptoKeyInvalid` error if it's the wrong length.
3. `decryptToken` rejects unknown versions with a declared error.
4. Reuse the constant-time comparison from `src/server/oauth.ts` (`stateMatches`) by moving it here.

## Acceptance

- [ ] Round-trip tests, tamper tests (a flipped byte fails), wrong-key tests, ULID ordering tests.
