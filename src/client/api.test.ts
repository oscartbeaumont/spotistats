import { Effect } from "effect";
import { HttpApiError } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFailureMessage, runApi, setUnauthorizedHandler } from "./api";

afterEach(() => setUnauthorizedHandler(null));

describe("runApi", () => {
  it("returns the success value", async () => {
    await expect(runApi(Effect.succeed("ok"))).resolves.toBe("ok");
  });

  it("signs the app out when the worker answers 401", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    await expect(
      runApi(Effect.fail(new HttpApiError.Unauthorized({}))),
    ).rejects.toBeInstanceOf(HttpApiError.Unauthorized);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("sends a mutation once when retries are off", async () => {
    let attempts = 0;
    const effect = () =>
      Effect.suspend(() => {
        attempts += 1;

        return Effect.fail({ _tag: "UpstreamError", status: 503 });
      });

    await expect(
      runApi(effect(), { retry: "none" }),
    ).rejects.toMatchObject({ _tag: "UpstreamError" });
    expect(attempts).toBe(1);
  });

  it("does not sign out for any other failure", async () => {
    const handler = vi.fn();
    setUnauthorizedHandler(handler);

    await expect(
      runApi(Effect.fail(new HttpApiError.Forbidden({}))),
    ).rejects.toBeInstanceOf(HttpApiError.Forbidden);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("apiFailureMessage", () => {
  it("explains an expired session", () => {
    expect(apiFailureMessage(new HttpApiError.Unauthorized({}))).toMatch(/session expired/i);
  });

  it("explains a refusal", () => {
    expect(apiFailureMessage(new HttpApiError.Forbidden({}))).toMatch(/don't have access/i);
  });

  it("reads the status a response carried", () => {
    expect(apiFailureMessage({ response: { status: 404 } })).toMatch(/couldn't find/i);
    expect(apiFailureMessage({ response: { status: 429 } })).toMatch(/too many requests/i);
    expect(apiFailureMessage({ response: { status: 503 } })).toMatch(
      /couldn't reach that service/i,
    );
  });

  it("recognises a dropped connection by its wording", () => {
    expect(apiFailureMessage(new TypeError("Failed to fetch"))).toMatch(/couldn't reach/i);
  });

  it("falls back to a generic message", () => {
    expect(apiFailureMessage({})).toMatch(/something went wrong/i);
  });
});
