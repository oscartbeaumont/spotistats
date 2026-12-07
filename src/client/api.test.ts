import { Effect } from "effect";
import { HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import { HttpApiError } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { UpstreamError } from "~/api";

import { apiFailureMessage, runApi } from "./api";
import { SpotifyUnauthenticatedError } from "./spotify";
import { authStore, setAuthStore } from "./storage";

it("does not let an old worker API request log out a new session", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer old", linkToUri: false });
  let reject!: () => void;

  const request = runApi(Effect.tryPromise({
    try: () => new Promise<never>((_resolve, fail) => { reject = () => fail(new Error()); }),
    catch: () => new HttpApiError.Unauthorized({}),
  }));

  const result = expect(request).rejects.toThrow("401 Unauthorized");
  setAuthStore({ status: "authenticated", accessToken: "Bearer new", linkToUri: false });
  reject();
  await result;
  expect(authStore()).toMatchObject({ status: "authenticated", accessToken: "Bearer new" });
});

it("clears the rejected worker API session", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer token", linkToUri: false });
  await expect(runApi(Effect.fail(new HttpApiError.Unauthorized({})))).rejects.toThrow("401 Unauthorized");
  expect(authStore()).toEqual({ status: "empty" });
});

/** The shape a dropped fetch arrives as: `HttpClientError`/`TransportError`. */
const droppedConnection = () =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request: HttpClientRequest.get("http://localhost/api/account/stats"),
    }),
  });

it("retries a dropped connection instead of failing the page", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer token", linkToUri: false });
  let attempts = 0;

  const result = await runApi(
    Effect.gen(function* () {
      attempts += 1;

      if (attempts < 2) return yield* droppedConnection();

      return "ok";
    }),
  );

  expect(result).toBe("ok");
  expect(attempts).toBe(2);
});

it("does not retry a failure the server answered", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer token", linkToUri: false });
  let attempts = 0;
  await expect(
    runApi(
      Effect.gen(function* () {
        attempts += 1;

        // The client's retry filter has to cope with untagged failures too.
        // oxlint-disable-next-line effecttsgo/global-error-in-effect-failure -- the test asserts untagged errors still reach the caller
        return yield* Effect.fail(new Error("UpstreamError"));
      }),
    ),
  ).rejects.toThrow("UpstreamError");
  expect(attempts).toBe(1);
});

/** The tagged error the worker's 502 decodes into, with Spotify's own status. */
const upstreamFailure = (status: number) =>
  new UpstreamError({
    service: "spotify",
    message: `Spotify API failed: ${status}`,
    status,
  });

it("retries a transient upstream failure instead of failing the page", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer token", linkToUri: false });
  let attempts = 0;

  const result = await runApi(
    Effect.gen(function* () {
      attempts += 1;

      if (attempts < 2) return yield* upstreamFailure(503);

      return "ok";
    }),
  );

  expect(result).toBe("ok");
  expect(attempts).toBe(2);
});

describe("api failure wording", () => {
  const request = HttpClientRequest.get("http://localhost/api/account/stats");

  /** A response error the way the client builds one for an undeclared status. */
  const responseError = (status: number) =>
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request,
        response: HttpClientResponse.fromWeb(
          request,
          new Response(null, { status }),
        ),
        description: "undeclared status code",
      }),
    });

  it("treats an unauthenticated session as expired", () => {
    expect(apiFailureMessage(new SpotifyUnauthenticatedError())).toBe(
      "Your session expired. Sign in again.",
    );
    expect(apiFailureMessage(new HttpApiError.Unauthorized({}))).toBe(
      "Your session expired. Sign in again.",
    );
  });

  it("explains a forbidden feature without reusing the raw tag", () => {
    expect(apiFailureMessage(new HttpApiError.Forbidden({}))).toBe(
      "You don't have access to this. Sign in again or contact support.",
    );
  });

  it("explains a missing record", () => {
    expect(apiFailureMessage(responseError(404))).toBe(
      "We couldn't find that. It may have been removed.",
    );
  });

  it("explains a rate limit", () => {
    expect(apiFailureMessage(responseError(429))).toBe(
      "Too many requests. Wait a moment and try again.",
    );
  });

  it("explains a 5xx response", () => {
    expect(apiFailureMessage(responseError(500))).toBe(
      "The stats service didn't answer. Try again in a moment.",
    );
    expect(apiFailureMessage(responseError(503))).toBe(
      "The stats service didn't answer. Try again in a moment.",
    );
  });

  it("treats the worker's decoded 502 as the service not answering", () => {
    expect(apiFailureMessage(upstreamFailure(503))).toBe(
      "The stats service didn't answer. Try again in a moment.",
    );
  });

  it("explains a connection the browser could not make", () => {
    expect(apiFailureMessage(droppedConnection())).toBe(
      "Couldn't reach Spotistats. Check your connection and try again.",
    );
    expect(apiFailureMessage(new TypeError("Failed to fetch"))).toBe(
      "Couldn't reach Spotistats. Check your connection and try again.",
    );
    expect(apiFailureMessage(new TypeError("Load failed"))).toBe(
      "Couldn't reach Spotistats. Check your connection and try again.",
    );
  });

  it("falls back to plain copy for a failure it cannot classify", () => {
    expect(apiFailureMessage(new Error("boom"))).toBe(
      "Something went wrong. Try again in a moment.",
    );
  });

  it("never leaks the request URL into the copy", () => {
    // A decode failure on a successful response has no status to map and its
    // raw message names the endpoint.
    const decodeFailure = new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request,
        response: HttpClientResponse.fromWeb(request, new Response(null)),
        description: "Expected an object",
      }),
    });

    expect(apiFailureMessage(decodeFailure)).not.toContain("http");
    expect(apiFailureMessage(droppedConnection())).not.toContain("http");
  });
});

it("does not retry an upstream rejection", async () => {
  setAuthStore({ status: "authenticated", accessToken: "Bearer token", linkToUri: false });
  let attempts = 0;

  const failure = runApi(
    Effect.gen(function* () {
      attempts += 1;

      return yield* upstreamFailure(400);
    }),
  );

  await expect(failure).rejects.toBeInstanceOf(UpstreamError);
  await expect(failure).rejects.toMatchObject({ status: 400 });
  expect(attempts).toBe(1);
});
