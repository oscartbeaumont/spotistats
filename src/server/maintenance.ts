/**
 * The maintenance switch behind the `MAINTENANCE_MODE` var.
 *
 * An operator flips the var and redeploys, so the holding page front-runs every
 * page and every API route: a cutover never mixes two versions of the app. The
 * parsing lives here, away from the Worker runtime, so the middleware, the cron
 * and the queue handlers read the switch the same way and tests need no
 * bindings.
 */

/** How long a holding response asks the caller to wait before retrying. */
export const maintenanceRetryAfterSeconds = 3600;

export interface MaintenanceMode {
  /** Whether requests are being held back. */
  readonly active: boolean;
  /** The addresses let through, matched exactly against `CF-Connecting-IP`. */
  readonly allowedIps: ReadonlySet<string>;
}

const off: MaintenanceMode = { active: false, allowedIps: new Set() };

const allowPrefix = "allow:";

/**
 * Reads `MAINTENANCE_MODE`: `off` (or unset), `on`, or `allow:<ip>[,<ip>]`.
 *
 * An unrecognised value means `off`. A typo while flipping the switch has to
 * leave the site up: locking every visitor out over a misspelt var is the worse
 * failure, and the cutover already holds a backup.
 */
export function parseMaintenanceMode(value: string | undefined): MaintenanceMode {
  const mode = (value ?? "").trim();
  const lower = mode.toLowerCase();

  if (lower === "" || lower === "off") return off;

  if (lower === "on") return { active: true, allowedIps: new Set() };

  if (lower.startsWith(allowPrefix)) {
    const allowedIps = mode
      .slice(allowPrefix.length)
      .split(",")
      .map((ip) => ip.trim())
      .filter((ip) => ip !== "");

    // `allow:` with no addresses still holds the site: an operator asking for
    // an allow list and naming nobody must not open it to everybody.
    return { active: true, allowedIps: new Set(allowedIps) };
  }

  return off;
}

/** Whether the cron and queue handlers should no-op while the site is held. */
export const isMaintenanceOn = (value: string | undefined): boolean =>
  parseMaintenanceMode(value).active;

/**
 * Whether a request may reach the app while the site is held.
 *
 * The address comes from `CF-Connecting-IP`, which only Cloudflare can set on
 * a production request, so an allow-listed visitor cannot be spoofed.
 */
export function maintenanceAllows(
  mode: MaintenanceMode,
  clientIp: string | null,
): boolean {
  if (!mode.active) return true;

  const ip = clientIp?.trim() ?? "";

  return ip !== "" && mode.allowedIps.has(ip);
}

/**
 * Files under `assets/` and the root static files are served by the platform
 * before the Worker, so a holding response never needs them. Letting the
 * handful that do reach the Worker through keeps a missing image a 404 rather
 * than a holding page, and keeps `robots.txt` readable during the window.
 */
const rootAssets: ReadonlySet<string> = new Set([
  "/favicon.ico",
  "/manifest.webmanifest",
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/llms-full.txt",
]);

export function isAssetRequest(pathname: string): boolean {
  return pathname.startsWith("/assets/") || rootAssets.has(pathname.toLowerCase());
}

/** The holding page. Static and self-contained, so it needs no app JavaScript. */
const maintenancePage = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex" />
    <title>Spotistats is offline for maintenance</title>
    <style>
      :root {
        color-scheme: light;
      }
      * {
        box-sizing: border-box;
      }
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        /* A pixel gutter, so 200% text on a phone does not lose the screen to
           rem-based padding before the copy is even read. */
        padding: 16px;
        background: #f0ede8;
        color: #0a0a0a;
        font-family: ui-monospace, "Courier New", Courier, monospace;
        line-height: 1.6;
      }
      main {
        width: 100%;
        max-width: 34rem;
        border: 4px solid #0a0a0a;
        padding: 1.25rem;
        background: #f0ede8;
        box-shadow: 6px 6px 0 #0a0a0a;
      }
      .eyebrow {
        margin: 0 0 0.75rem;
        font-size: 0.65rem;
        font-weight: 900;
        letter-spacing: 0.2em;
        text-transform: uppercase;
        color: #5c5c5c;
      }
      h1 {
        margin: 0 0 1rem;
        font-size: clamp(1.25rem, 7vw, 2.5rem);
        font-weight: 900;
        line-height: 1.05;
        letter-spacing: -0.02em;
        text-transform: uppercase;
        overflow-wrap: anywhere;
      }
      p {
        margin: 0 0 0.75rem;
        font-size: 0.95rem;
      }
      p:last-child {
        margin-bottom: 0;
      }
      @media (max-width: 360px) {
        main {
          padding: 1rem;
        }
        h1 {
          font-size: clamp(1rem, 7vw, 2.5rem);
        }
      }
      @media (min-width: 480px) {
        main {
          padding: 2rem;
          box-shadow: 8px 8px 0 #0a0a0a;
        }
      }
    </style>
  </head>
  <body>
    <main>
      <p class="eyebrow">Maintenance</p>
      <h1>Spotistats is being rebuilt</h1>
      <p>
        The site is offline for about an hour while we move your listening
        history to the new version.
      </p>
      <p>
        Your history is safe and you do not need to do anything. Come back in a
        little while and sign in again.
      </p>
    </main>
  </body>
</html>
`;

const heldHeaders = {
  "Cache-Control": "no-store",
  "Retry-After": String(maintenanceRetryAfterSeconds),
} as const;

/** The 503 for a page request while the site is held. */
export function maintenancePageResponse(): Response {
  return new Response(maintenancePage, {
    status: 503,
    headers: { ...heldHeaders, "Content-Type": "text/html; charset=utf-8" },
  });
}

/** The body an API caller gets while the site is held. */
const maintenanceApiBody = {
  error: "maintenance",
  message: "Spotistats is offline for maintenance. Try again in about an hour.",
} as const;

/** The 503 JSON for an `/api/*` request while the site is held. */
export function maintenanceApiResponse(): Response {
  return new Response(JSON.stringify(maintenanceApiBody), {
    status: 503,
    headers: {
      ...heldHeaders,
      "Content-Type": "application/json; charset=utf-8",
    },
  });
}