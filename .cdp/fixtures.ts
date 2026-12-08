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

/**
 * A connection a QA account holds.
 *
 * The development sign-in links these without a credential, so a page that
 * needs a connected service can be reviewed until a real provider handshake
 * is available. Omit `externalUserId`: the sign-in derives one per account,
 * and (service, external id) is unique across the whole database, so a
 * repeated id links nothing.
 */
export interface DemoIdentity {
  readonly service:
    | "spotify"
    | "apple-music"
    | "youtube-music"
    | "lastfm"
    | "soundcloud";
  readonly displayName?: string;
  readonly externalUserId?: string;
  readonly scopes?: string;
}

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
  /** Connections with their own display name or scopes. */
  readonly identities?: readonly DemoIdentity[];
  /**
   * Makes the account a public profile with this name and seeds a month of
   * plays (T34). The server may suffix a name another run already took, so
   * the resolved name is returned.
   */
  readonly publicProfile?: string;
}

/**
 * Creates a QA account and adopts its session cookie. Returns the public
 * profile's resolved username when one was asked for.
 */
export async function signIn(
  page: any,
  options: SignInOptions = {},
): Promise<string | null> {
  const displayName = options.displayName ?? demoDisplayName;
  const identities = options.identities ?? [];

  await page.goto("/");
  const username = await page.evaluate(
    async ({
      displayName: name,
      identities: connections,
      services,
      linkedService,
      publicProfile,
    }: {
      displayName: string;
      identities: readonly DemoIdentity[];
      services: readonly string[];
      linkedService?: string;
      publicProfile?: string;
    }) => {
      const response = await fetch("/__dev/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: name,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(services.length === 0 ? {} : { services }),
          ...(linkedService === undefined ? {} : { linkService: linkedService }),
          ...(connections.length === 0 ? {} : { identities: connections }),
          ...(publicProfile === undefined ? {} : { publicProfile }),
        }),
      });

      if (!response.ok) {
        throw new Error(`Development sign-in failed: ${response.status}`);
      }

      const body = (await response.json()) as {
        profile?: { username?: string } | null;
      };

      return body.profile?.username ?? null;
    },
    {
      displayName,
      identities,
      services: options.services ?? [],
      linkedService: options.linkedService,
      publicProfile: options.publicProfile,
    },
  );

  await page.goto(options.at ?? "/");

  return username;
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
