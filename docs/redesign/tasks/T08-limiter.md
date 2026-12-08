# T08 UpstreamLimiter Durable Object

**Phase:** 1 · **Depends on:** T01 · **Read:** ARCHITECTURE §6.4

## Files

- `src/server/limiter/UpstreamLimiter.ts`: Durable Object: token bucket + daily unit budget + shared backoff
- `src/server/limiter/client.ts`: `Upstream` Effect service: `call(service, { cost, priority }, effect)` = acquire → run → on `ServiceRateLimited` report and retry (exponential, jittered, max 5)
- `src/server/limiter/config.ts`: the per-service limits and YouTube costs from ARCHITECTURE §6.4
- tests (pure bucket logic separated from the Durable Object)

## Steps

1. The bucket refills continuously; `acquire` returns either a grant or `retryAfterMs`. Callers wait (`Effect.sleep`) and re-acquire; in Workflows they use `step.sleep` for waits over 30s.
2. YouTube budget: units per Pacific day; `interactive` can use the reserved last 1,000; when exhausted, return `quotaResetsAtMs` (next midnight America/Los_Angeles).
3. `report429(retryAfterMs)` pauses all grants for that service until then.

## Acceptance

- [ ] Tests: refill rate, burst, priority reservation, Pacific midnight reset across DST, 429 pause.
