# T19 Track matching engine

**Phase:** 3 · **Depends on:** T10 · **Read:** ARCHITECTURE §7.1

## Files

- `src/lib/matching.ts`: `normalise`, `versionFlags`, `similarity` (token-set Jaro-Winkler), `score(source, candidate)`, `bucket(score)`
- `src/lib/matching.test.ts`: a table of at least 60 real-world-shaped fictional cases
- `src/server/matching/matcher.ts`: `Matcher` service: `match(track, targetService)` = cache → ISRC lookup → search (two queries: `"artist title"`, then title only) → score → bucket → write the cache

## Cases the tests must cover

- Exact ISRC → 1.0 regardless of title differences.
- "Song (feat. X)" vs "Song" with artists [A, X] → confident.
- "Song - 2011 Remaster" vs "Song" → confident (remaster isn't penalised).
- "Song (Live)" vs "Song" → not confident (live flag mismatch).
- Duration 3:30 vs 3:31 → no penalty; vs 4:10 → heavy penalty.
- Non-Latin titles (Japanese, Cyrillic) compare after NFKD without being emptied.
- YouTube "Artist - Song (Official Audio)" by "Artist - Topic" parses the artist out of the title when the channel isn't a Topic channel.
- Ties: prefer the candidate with an ISRC, then the closer duration, then the higher popularity if available.

## Acceptance

- [ ] All cases pass. `normalise` is also used by UserStore (T06): move any temporary copy here.
