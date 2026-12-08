import assert from "node:assert/strict";

/**
 * Fictional fixtures and helpers shared by the QA scenarios.
 *
 * Signing in goes through the Worker's development-only `POST /__dev/session`,
 * which creates a throwaway account and sets the real session cookie. The
 * server can therefore render the signed-in shell on the very first request,
 * exactly as it does for a real session, and nothing here touches Spotify or a
 * real account.
 */

export const demoDisplayName = "Dana Lopez";

export interface SignInOptions {
  readonly displayName?: string;
  /** Navigate here after signing in; defaults to the overview. */
  readonly at?: string;
  /** Services to link to the throwaway account, e.g. `["spotify"]`. */
  readonly services?: readonly string[];
  /**
   * Attach one tokenless identity with history on, so a page that branches on
   * the connection sees the connected case. Development-only.
   */
  readonly linkedService?: string;
}

/** Creates a QA account and adopts its session cookie. */
export async function signIn(page: any, options: SignInOptions = {}) {
  const displayName = options.displayName ?? demoDisplayName;

  await page.goto("/");
  await page.evaluate(
    async ({
      displayName: name,
      services,
      linkedService,
    }: {
      displayName: string;
      services: readonly string[];
      linkedService?: string;
    }) => {
      const response = await fetch("/__dev/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: name,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          services,
          ...(linkedService === undefined ? {} : { linkService: linkedService }),
        }),
      });

      if (!response.ok) {
        throw new Error(`Development sign-in failed: ${response.status}`);
      }
    },
    {
      displayName,
      services: options.services ?? [],
      linkedService: options.linkedService,
    },
  );

  await page.goto(options.at ?? "/");
}

/** Drops the session cookie without changing the account. */
export async function signOut(page: any) {
  await page.context().clearCookies();
}

/** No horizontal overflow, measured at the document root. */
export async function assertNoHorizontalOverflow(page: any, label: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `${label}: horizontal overflow ${overflow.scrollWidth} > ${overflow.innerWidth}`,
  );
}

export async function setFontScale(page: any, percent: number) {
  await page.evaluate((value: number) => {
    document.documentElement.style.fontSize = `${value}%`;
  }, percent);
}

/** The page's active navigation label, or null when neither bar is visible. */
export async function activeTab(page: any): Promise<string | null> {
  return page.evaluate(() => {
    const current = document.querySelector('[aria-current="page"]');
    const link = current?.closest("a");

    return link instanceof HTMLAnchorElement ? (link.textContent ?? "").trim() : null;
  });
}
