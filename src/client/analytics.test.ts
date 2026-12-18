import type { CaptureResult, Properties } from "posthog-js";
import { HttpApiError } from "effect/http-api";
import { describe, expect, it, vi } from "vitest";

import { UpstreamError } from "~/api";

import {
  isChunkLoadError,
  isHandledError,
  isInjectedScriptError,
  isUnparseableScriptError,
  isUpstreamOutage,
  loginFailureReason,
  shouldDropEvent,
  syncCompletedProperties,
} from "./analytics";

const origin = "https://spotistats.otbeaumont.me";

const appPage = `${origin}/signin`;

/** An `UpstreamError` as the worker's 502 decodes into it. */
const upstream = (service: string, status: number | null) =>
  new UpstreamError({
    service,
    message: "failed",
    status,
  });

/** A PostHog `$exception` event carrying the given stack frames. */
const exception = (
  frames: ReadonlyArray<{ filename?: string }>,
  properties: Properties = {},
): CaptureResult => ({
  uuid: "event",
  event: "$exception",
  properties: {
    $current_url: appPage,
    ...properties,
    $exception_list: [{ stacktrace: { frames } }],
  },
});

describe("loginFailureReason", () => {
  it("ignores absent codes and non-funnel notices", () => {
    for (const code of [
      null,
      undefined,
      "",
      "relogin",
      "signin_required",
      "not_connected",
      "account_mismatch",
    ]) {
      expect(loginFailureReason(code), String(code)).toBeNull();
    }
  });

  it("maps the callback failure codes to funnel reasons", () => {
    expect(loginFailureReason("access_denied")).toBe("denied");
    expect(loginFailureReason("state_mismatch")).toBe("state_mismatch");
    expect(loginFailureReason("unavailable")).toBe("unavailable");
    expect(loginFailureReason("service_unavailable")).toBe("unavailable");
  });

  it("keeps the server's failure reasons distinct", () => {
    // An expired state row is not a provider rejection: the callback never
    // reached Spotify, so the funnel must not blame Spotify for it.
    expect(loginFailureReason("expired")).toBe("expired");
    expect(loginFailureReason("missing_code")).toBe("missing_code");
    expect(loginFailureReason("token_expired")).toBe("token_expired");
    expect(loginFailureReason("scope_missing")).toBe("scope_missing");
    expect(loginFailureReason("internal")).toBe("internal");
    expect(loginFailureReason("rejected")).toBe("rejected");
  });

  it("falls back to rejected for an unknown code", () => {
    expect(loginFailureReason("something-new")).toBe("rejected");
  });
});

describe("syncCompletedProperties", () => {
  it("reports a first sync when the account had no plays before", () => {
    expect(syncCompletedProperties({ plays: 120, everPlayed: false })).toEqual({
      firstSync: true,
      plays: 120,
    });

    // The first load has not asked whether the account ever played yet.
    expect(syncCompletedProperties({ plays: 120, everPlayed: null })).toEqual({
      firstSync: true,
      plays: 120,
    });
  });

  it("reports a later sync when the account already had plays", () => {
    expect(syncCompletedProperties({ plays: 120, everPlayed: true })).toEqual({
      firstSync: false,
      plays: 120,
    });
  });

  it("does not report an empty answer as a completed sync", () => {
    expect(syncCompletedProperties({ plays: 0, everPlayed: false })).toBeNull();
    expect(syncCompletedProperties({ plays: 0, everPlayed: true })).toBeNull();
  });
});

describe("isInjectedScriptError", () => {
  it("drops frames that name the document, as Chrome iOS reports them", () => {
    expect(
      isInjectedScriptError([{ filename: appPage }, { filename: appPage }], appPage),
    ).toBe(true);
  });

  it("compares by path, so a query string still counts as the document", () => {
    expect(
      isInjectedScriptError([{ filename: `${appPage}?start=1` }], appPage),
    ).toBe(true);
  });

  it("drops a frame that names another route, as a single-page navigation reports it", () => {
    expect(
      isInjectedScriptError(
        [{ filename: `${origin}/` }, { filename: `${origin}/library` }],
        `${origin}/top/tracks`,
      ),
    ).toBe(true);
  });

  it("drops same-origin frames that are not built chunks", () => {
    expect(
      isInjectedScriptError([{ filename: `${origin}/assets/logo.svg` }], appPage),
    ).toBe(true);
  });

  it("drops `<anonymous>` frames, as Chromium reports inline code", () => {
    expect(isInjectedScriptError([{ filename: "<anonymous>" }], appPage)).toBe(true);
  });

  it("drops frames with no filename, or one on another scheme", () => {
    expect(isInjectedScriptError([{}], appPage)).toBe(true);
    expect(
      isInjectedScriptError([{ filename: "chrome-extension://abc/inject.js" }], appPage),
    ).toBe(true);
  });

  it("keeps an exception with a frame in a script the app served", () => {
    expect(
      isInjectedScriptError(
        [
          { filename: appPage },
          { filename: `${origin}/assets/app-abc123.js` },
        ],
        appPage,
      ),
    ).toBe(false);
  });

  it("keeps an exception with no frames", () => {
    expect(isInjectedScriptError([], appPage)).toBe(false);
  });

  it("reads the normalised `source` name as well as `filename`", () => {
    expect(
      isInjectedScriptError(
        [{ source: `${origin}/assets/app-abc123.js` }],
        appPage,
      ),
    ).toBe(false);
  });
});

describe("isUnparseableScriptError", () => {
  it("drops Safari's identifier-after-number parse error", () => {
    expect(
      isUnparseableScriptError([
        {
          type: "SyntaxError",
          value: "No identifiers allowed directly after numeric literal",
        },
      ]),
    ).toBe(true);
  });

  it("drops Firefox's wording for the same parse error", () => {
    expect(
      isUnparseableScriptError([
        {
          type: "SyntaxError",
          value: "identifier starts immediately after numeric literal",
        },
      ]),
    ).toBe(true);
  });

  it("keeps a `JSON.parse` failure, which is the app's own bug", () => {
    expect(
      isUnparseableScriptError([
        { type: "SyntaxError", value: "JSON Parse error: Unexpected token" },
      ]),
    ).toBe(false);
  });

  it("keeps other exceptions that mention a numeric literal", () => {
    expect(
      isUnparseableScriptError([
        { type: "TypeError", value: "numeric literal is not a function" },
      ]),
    ).toBe(false);
  });
});

describe("isUpstreamOutage", () => {
  it("treats a service's 5xx as an outage", () => {
    expect(isUpstreamOutage(upstream("spotify", 503))).toBe(true);
    expect(isUpstreamOutage(upstream("spotify", 500))).toBe(true);
  });

  it("treats rate limiting as an outage", () => {
    expect(isUpstreamOutage(upstream("spotify", 429))).toBe(true);
  });

  it("keeps a request the service rejected as an app issue", () => {
    expect(isUpstreamOutage(upstream("spotify", 400))).toBe(false);
  });

  it("keeps an unexpected response shape as an app issue", () => {
    // No status means the response did not decode, which the app must fix.
    expect(isUpstreamOutage(upstream("spotify", null))).toBe(false);
  });

  it("leaves a failure with no service alone", () => {
    expect(isUpstreamOutage({ _tag: "UpstreamError" })).toBe(false);
  });
});

describe("isChunkLoadError", () => {
  it("recognises the browsers' dynamic-import failures", () => {
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://spotistats.otbeaumont.me/assets/Top-abc.js",
        ),
      ),
    ).toBe(true);
    expect(
      isChunkLoadError(
        new TypeError(
          "error loading dynamically imported module: https://spotistats.otbeaumont.me/assets/Top-abc.js",
        ),
      ),
    ).toBe(true);
    expect(
      isChunkLoadError(new Error("Unable to preload CSS for /assets/app.css")),
    ).toBe(true);
  });

  it("keeps other failures as app issues", () => {
    expect(isChunkLoadError(new TypeError("undefined is not an object"))).toBe(false);
    expect(isChunkLoadError(new Error("boom"))).toBe(false);
    expect(isChunkLoadError(undefined)).toBe(false);
  });
});

describe("isHandledError", () => {
  it("treats an expired session as handled", () => {
    // A 401 signs the user out; it is not a crash to file.
    expect(isHandledError(new HttpApiError.Unauthorized({}))).toBe(true);
  });

  it("treats an upstream outage as handled", () => {
    expect(isHandledError(upstream("spotify", 503))).toBe(true);
  });

  it("treats a failed chunk load as handled", () => {
    expect(isHandledError(new TypeError("Importing a module script failed."))).toBe(true);
  });

  it("still reports real failures", () => {
    expect(isHandledError(new Error("boom"))).toBe(false);
    expect(isHandledError(undefined)).toBe(false);
  });
});

describe("analytics exception filter", () => {
  it("drops injected-script exceptions before they reach PostHog", () => {
    const injected = exception([{ filename: appPage }]);
    expect(shouldDropEvent(injected)).toBe(true);

    // No `$current_url` on the event: fall back to the live page URL.
    vi.stubGlobal("window", { location: { href: appPage } });

    const withoutUrl = exception([{ filename: appPage }], {
      $current_url: undefined,
    });

    expect(shouldDropEvent(withoutUrl)).toBe(true);
    vi.unstubAllGlobals();

    const app = exception([{ filename: `${origin}/assets/app.js` }]);
    expect(shouldDropEvent(app)).toBe(false);

    // A browser parse error carries no frames to classify, so it needs its
    // own rule.
    const parseError: CaptureResult = {
      uuid: "parse",
      event: "$exception",
      properties: {
        $current_url: appPage,
        $exception_list: [
          {
            type: "SyntaxError",
            value: "No identifiers allowed directly after numeric literal",
          },
        ],
      },
    };

    expect(shouldDropEvent(parseError)).toBe(true);

    // A chunk load that recovery reloads past is not an app issue.
    const chunkError: CaptureResult = {
      uuid: "chunk",
      event: "$exception",
      properties: {
        $current_url: appPage,
        $exception_list: [
          {
            type: "TypeError",
            value: "Importing a module script failed.",
          },
        ],
      },
    };

    expect(shouldDropEvent(chunkError)).toBe(true);

    const pageview: CaptureResult = {
      uuid: "pageview",
      event: "$pageview",
      properties: {},
    };

    expect(shouldDropEvent(pageview)).toBe(false);
  });
});
