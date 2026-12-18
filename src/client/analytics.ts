/**
 * PostHog analytics, loaded only in the browser.
 *
 * The module is imported by the app root, which the server also renders, so
 * the library is loaded with a dynamic import behind a browser guard. It is
 * disabled in development: nothing is loaded, initialized or sent.
 *
 * Error reporting and the product-event taxonomy live here so callers import
 * one module and the events stay in one place.
 */

import { Option, Predicate, Schema } from "effect";
import type { CaptureResult, Properties } from "posthog-js";
import type posthog from "posthog-js";

import type {
  ServiceId,
  StatsRange,
  TopKind,
  TopListSource,
  UpstreamError,
} from "~/api";
import type { TopRange } from "~/lib/paging";
import type { RoutePage } from "~/lib/routes";

export type PostHogClient = typeof posthog;

/**
 * Loads the PostHog client once and shares the promise. The mutable cache is
 * private to this closure so no other code can reset it mid-session.
 */
const loadPostHogClient = (() => {
  let client: Promise<PostHogClient> | undefined;

  return (): Promise<PostHogClient> => {
    client ??= import("posthog-js").then(({ default: posthog }) => {
      posthog.init("phc_qSpwCaUTRLVqXQYGL8zE5RMfm98NUQFiFJdMYymxLSWh", {
        api_host: "/ph_ed90f8",
        ui_host: "https://us.posthog.com",
        defaults: "2025-05-24",
        person_profiles: "identified_only",
        capture_exceptions: true,
        // PostHog files the document load as its own `$pageview`; the router
        // records every later client navigation itself.
        capture_pageview: true,
        // Injected and inline scripts report the page URL or `<anonymous>` as
        // their frame filename, so their errors look like app crashes. Drop them
        // rather than filing an issue the app cannot fix.
        before_send: (event) => {
          if (event === null) return event;

          return shouldDropEvent(event) ? null : event;
        },
      });

      return posthog;
    });

    return client;
  };
})();

/** One frame of a PostHog `$exception` stack. Client events use `filename`. */
const ExceptionFrame = Schema.Struct({
  filename: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
});

type ExceptionFrame = typeof ExceptionFrame.Type;

/** One entry of an `$exception` event's exception list. */
const ExceptionEntry = Schema.Struct({
  type: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  stacktrace: Schema.optional(
    Schema.Struct({ frames: Schema.optional(Schema.Array(ExceptionFrame)) }),
  ),
});

type ExceptionEntry = typeof ExceptionEntry.Type;

const ExceptionList = Schema.Array(ExceptionEntry);

/** The exceptions an `$exception` event carries. */
function exceptionList(event: CaptureResult): ReadonlyArray<ExceptionEntry> {
  return Option.getOrElse(
    Schema.decodeUnknownOption(ExceptionList)(event.properties["$exception_list"]),
    () => [],
  );
}

/** Every stack frame across an `$exception` event's exception list. */
function exceptionFrames(exceptions: ReadonlyArray<ExceptionEntry>): ExceptionFrame[] {
  return exceptions.flatMap((exception) => exception.stacktrace?.frames ?? []);
}

/** The extension of a built JavaScript chunk. */
const scriptPath = /\.(?:c|m)?js$/;

/**
 * Whether a frame names a script the app served.
 *
 * Injected and inline scripts are never bundled by the app, so their frames
 * name something else: Chrome iOS reports its injected content script and the
 * browser reports inline handlers and string-evaluated code as the page URL
 * (or, while a single-page app navigates, as one of its routes), Chromium
 * reports them as `<anonymous>`, and extensions use their own scheme.
 *
 * A script the app served is therefore a same-origin `http(s)` URL that names
 * a built chunk: a document, a route or inline code is an extensionless page
 * path, while the bundles Vite emits end in `.js`. Matching the document path
 * alone missed frames that named a route the app had navigated to without a
 * reload, so those crashes were filed as app issues.
 */
function namesAppScript(frame: ExceptionFrame, pageUrl: string): boolean {
  const filename = frame.filename ?? frame.source;

  if (!filename || filename.startsWith("<")) return false;

  try {
    const script = new URL(filename, pageUrl);
    const document = new URL(pageUrl);

    if (script.origin !== document.origin) return false;

    if (script.protocol !== "http:" && script.protocol !== "https:") {
      return false;
    }

    return scriptPath.test(script.pathname);
  } catch {
    return false;
  }
}

/**
 * Whether an exception came from a script the app does not serve.
 *
 * PostHog groups these as app issues because injected frames share the app's
 * origin, and its own injected-script filter only matches the scripts that
 * sign their errors (Firefox's `__firefox__` and Chrome iOS's `__gCrWeb`). A
 * real error from this app always has at least one frame in a script it
 * served, so an exception with no such frame is safe to drop.
 */
export function isInjectedScriptError(
  frames: ReadonlyArray<ExceptionFrame>,
  pageUrl: string,
): boolean {
  if (frames.length === 0) return false;

  return frames.every((frame) => !namesAppScript(frame, pageUrl));
}

/**
 * Every engine's wording for an identifier straight after a number literal.
 * Safari says "No identifiers allowed directly after numeric literal", Firefox
 * "identifier starts immediately after numeric literal", and V8 "Invalid or
 * unexpected token" — which is shared with too many other failures to match on,
 * so a V8 report is left alone.
 */
const afterNumericLiteral = /numeric literal/i;

/**
 * Whether the browser could not parse a script it downloaded.
 *
 * A `SyntaxError` with this wording means the engine found text such as `12px`
 * outside a string. Nothing the app ships can contain that — the build compiles
 * every chunk and would fail on it — so the script came from somewhere else: a
 * browser extension, an injected script, or a truncated download. Safari
 * reports these with no stack frames at all, so the frame-based filter below
 * cannot classify them.
 */
export function isUnparseableScriptError(
  exceptions: ReadonlyArray<ExceptionEntry>,
): boolean {
  return exceptions.some(
    (exception) =>
      exception.type === "SyntaxError" &&
      exception.value !== undefined &&
      afterNumericLiteral.test(exception.value),
  );
}

/**
 * Whether an upstream music service is unavailable or throttling the request.
 *
 * The app cannot fix an external outage, and the worker has already retried
 * transient 5xx responses, so a failure that reaches here is worth explaining
 * to the user but not worth filing as an app issue. A `null` status is
 * deliberately excluded: that is an unexpected response shape, which is the
 * app's problem to fix.
 */
export function isUpstreamOutage(error: unknown): error is UpstreamError {
  if (!Predicate.isTagged(error, "UpstreamError")) return false;

  if (!Predicate.hasProperty(error, "status")) return false;

  if (error.status !== null && !Schema.is(Schema.Finite)(error.status)) {
    return false;
  }

  return error.status === 429 || (error.status !== null && error.status >= 500);
}

/**
 * Every browser's wording for a dynamic import that did not load.
 *
 * A deploy replaces the hashed route chunks, and a mobile connection can drop
 * the request for one. Vite turns the rejection into `vite:preloadError`,
 * `installChunkRecovery` reloads, and the boundary sees the rejected import on
 * the way out. There is no app bug to fix, so it must not file an issue.
 */
const chunkLoadFailure =
  /dynamically imported module|importing a module script failed|unable to preload css/i;

/** Whether an error is a failed lazy-chunk load that recovery reloads past. */
const MessagedError = Schema.Struct({ message: Schema.String });

export function isChunkLoadError(
  error: unknown,
): error is { readonly message: string } {
  const messaged = Option.getOrNull(
    Schema.decodeUnknownOption(MessagedError)(error),
  );

  return messaged !== null && chunkLoadFailure.test(messaged.message);
}

/**
 * Whether an error is expected and already handled.
 *
 * A 401 means the stored session expired or was revoked. The request clears the
 * session and the layout sends the user to the sign-in screen, so the boundary
 * only ever sees the error on the way there. A service outage is the same: the
 * boundary offers a retry, but there is no bug to fix. A failed chunk load is
 * recovered by a reload. None is a crash worth an issue.
 */
export function isHandledError(
  error: unknown,
): error is UpstreamError | { readonly message: string } {
  if (Predicate.isTagged(error, "Unauthorized")) return true;

  return isUpstreamOutage(error) || isChunkLoadError(error);
}

/** Whether PostHog should drop this event before it is sent. */
export function shouldDropEvent(event: CaptureResult): boolean {
  if (event.event !== "$exception") return false;
  const exceptions = exceptionList(event);

  if (isUnparseableScriptError(exceptions)) return true;

  if (
    exceptions.some(
      (exception) =>
        exception.value !== undefined &&
        chunkLoadFailure.test(exception.value),
    )
  ) {
    return true;
  }

  const currentUrl: unknown = event.properties["$current_url"];

  const pageUrl = Schema.is(Schema.String)(currentUrl)
    ? currentUrl
    : window.location.href;

  return isInjectedScriptError(exceptionFrames(exceptions), pageUrl);
}

/**
 * Loads and initializes PostHog once, or returns `undefined` when analytics
 * must not run (server render, or a development build). Callers share the same
 * promise, so a call made before boot waits for initialization instead of
 * racing it.
 */
function analytics(): Promise<PostHogClient> | undefined {
  if (typeof window === "undefined" || import.meta.env.DEV) return undefined;

  return loadPostHogClient();
}

export function initAnalytics(): void {
  void analytics()?.catch(() => {
    // Analytics is best-effort. A blocked chunk or an unreachable host must
    // never surface as an unhandled rejection.
  });
}

/**
 * Runs an analytics call, ignoring a failed PostHog load. Analytics is
 * best-effort: a blocked chunk or an unreachable host must not break the app
 * or surface as an unhandled rejection.
 */
function runAnalytics(action: (posthog: PostHogClient) => void): void {
  void analytics()?.then(action).catch(() => {});
}

/** The shared PostHog client, or `undefined` when analytics must not run. */
export function posthogClient(): Promise<PostHogClient> | undefined {
  return analytics();
}

export function identifyUser(id: string, properties: Properties): void {
  runAnalytics((posthog) => posthog.identify(id, properties));
}

/**
 * Reports an error to PostHog error tracking. The app's error boundary handles
 * its errors, so PostHog's global handlers never see them. A no-op in
 * development, alongside the rest of analytics.
 */
export function captureError(cause: unknown): void {
  // An expired session is handled by signing the user out, so reporting it
  // files an issue nobody can fix.
  if (isHandledError(cause)) return;

  runAnalytics((posthog) => posthog.captureException(cause));
}

/**
 * Clears the identified person. Called on logout so a later login on the same
 * browser is not merged into the previous user's profile.
 */
export function resetAnalytics(): void {
  runAnalytics((posthog) => posthog.reset());
}

/** Where a failed login stopped, so the funnel can tell the modes apart. */
export type LoginFailureReason =
  | "state_mismatch"
  | "denied"
  | "unavailable"
  | "network_error"
  | "rejected"
  | "invalid_response"
  | "expired"
  | "missing_code"
  | "token_expired"
  | "scope_missing"
  | "internal";

/**
 * The failure reason for an OAuth `?error=` code, or null when the code is not
 * a sign-in failure.
 *
 * `relogin` is an expired session, and the linking codes only appear after a
 * signed-in person started a link or scope upgrade, so none of them belong in
 * the login funnel.
 */
export function loginFailureReason(
  code: string | null | undefined,
): LoginFailureReason | null {
  switch (code) {
    case null:
    case undefined:
    case "":
    case "relogin":
    case "signin_required":
    case "not_connected":
    case "account_mismatch":
      return null;
    case "access_denied":
      return "denied";
    case "state_mismatch":
      return "state_mismatch";
    case "unavailable":
    case "service_unavailable":
      return "unavailable";
    case "expired":
      return "expired";
    case "missing_code":
      return "missing_code";
    case "token_expired":
      return "token_expired";
    case "scope_missing":
      return "scope_missing";
    case "internal":
      return "internal";
    case "rejected":
    default:
      return "rejected";
  }
}

/** No-property events still pass an object, so every call site looks alike. */
type NoProperties = Record<string, never>;

/**
 * Every product event Spotistats records, mapped to the properties it carries.
 *
 * This map is the taxonomy: a renamed or misspelled event is a type error
 * rather than a data point that quietly stops arriving.
 */
export interface AnalyticsEvents {
  /** A client-side navigation, so PostHog's funnel sees every page. */
  page_view: { page: RoutePage; path: string };
  /** A visitor pressed one of the sign-in buttons. */
  login_started: { source: "signin_page" | "landing" };
  login_succeeded: NoProperties;
  login_failed: { reason: LoginFailureReason };
  logout: NoProperties;
  /** The history-sync switch changed for one connected service. */
  history_sync_changed: { service: ServiceId; enabled: boolean };
  /** A transfer or backup finished; its kind tells the funnels apart. */
  job_started: { kind: "import" | "transfer" | "backup" | "restore" | "merge" };
  job_finished: { kind: "import" | "transfer" | "backup" | "restore" | "merge" };
  /** The signed-in dashboard opened, and the range it opened on. */
  overview_viewed: { range: StatsRange };
  /** A top list opened, with the ranking it showed. */
  top_viewed: { kind: TopKind; range: TopRange; source: TopListSource };
  /** The listening story opened; autoplay marks a link that started the music. */
  rewind_viewed: { range: StatsRange; autoplay: boolean };
  /** The Library hub opened. */
  library_viewed: NoProperties;
  /**
   * A sync's plays became visible in the overview. The worker's queue is not
   * exposed to the browser, so this is the moment the person can see: the
   * account had no plays and now has some. `firstSync` separates that from a
   * later sync, and `plays` is what the account holds afterwards.
   */
  sync_completed: { firstSync: boolean; plays: number };
}

/**
 * The properties for a sync whose plays have just become visible.
 *
 * A first sync is the case where the account had no plays before, so the
 * total afterwards is what the sync added. A later sync is only known by its
 * result, not its delta, so its count is the account's total too.
 */
export function syncCompletedProperties(input: {
  readonly plays: number;
  readonly everPlayed: boolean | null;
}): { readonly firstSync: boolean; readonly plays: number } | null {
  if (input.plays <= 0) return null;

  return { firstSync: input.everPlayed !== true, plays: input.plays };
}

/**
 * Records a product event. A no-op in development and during server render,
 * alongside the rest of analytics.
 */
export function capture<K extends keyof AnalyticsEvents>(
  event: K,
  properties: AnalyticsEvents[K],
): void {
  runAnalytics((posthog) => posthog.capture(event, properties));
}
