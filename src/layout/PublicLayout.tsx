import { useLocation } from "@solidjs/router";
import { Match, Show, Switch } from "solid-js";
import type { JSX } from "@solidjs/web";

import { useSession } from "~/client/session";
import { isSignInPath, matchedRoute, routeKey } from "~/lib/routes";
import { isNotFoundPath } from "~/lib/seo";
import { SkipLink } from "~/components/SkipLink";
import { LogoLockup, LogoWordmark } from "~/ui/Logo";

/** The policy pages, which name themselves in the header. */
const legalPageNames = {
  "/privacy": "Privacy",
  "/security": "Security",
  "/terms": "Terms",
} as const;

const navLink =
  "no-underline text-small text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink";

const inkButton =
  "no-underline inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-control bg-ink px-4 text-small font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90";

/**
 * The chrome for signed-out pages: the landing page, sign-in, the policies,
 * a public profile and the 404. It is deliberately quieter than the app shell
 * so the page itself is the thing you look at.
 *
 * Four pages have their own header in the reference. Sign-in is the one
 * public page with somewhere to go back to and no reason to link the policies
 * twice, so its header is just the wordmark and a Back link. A policy page
 * names itself beside the wordmark ("Spotistats / Privacy") and links home,
 * and the 404 keeps the landing page's sign-in actions. A public profile is a
 * shared page before it is a sign-up page: its header is the wordmark and one
 * action. None of those four draws the site footer; each ends with its own
 * content, and a profile page keeps the footer because its own footer CTA
 * leads into it.
 */
export function PublicLayout(props: { children?: JSX.Element }) {
  const location = useLocation();
  const session = useSession();

  const path = () => location.pathname;
  const signIn = () => isSignInPath(path());
  const profile = () => matchedRoute(path()) === "/@:username";
  const legalName = () =>
    legalPageNames[routeKey(path()) as keyof typeof legalPageNames] ?? null;
  const legal = () => legalName() !== null;
  const notFound = () => isNotFoundPath(path());

  return (
    <div class="flex min-h-dvh flex-col bg-paper">
      <SkipLink />
      <header
        class={`public-chrome pt-[var(--safe-top)] ${
          signIn() || profile() ? "" : "border-b border-line"
        }`}
      >
        <Switch>
          {/* A public profile: the wordmark and one action. */}
          <Match when={profile()}>
            <div class="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-page py-4">
              <a href="/" aria-label="Spotistats home" class="no-underline">
                <LogoWordmark size={34} />
              </a>
              <nav aria-label="Site" class="flex items-center gap-4 text-small">
                <Show
                  when={!session.signedIn()}
                  fallback={
                    <a
                      href="/"
                      class="no-underline font-semibold text-ink transition-colors duration-[var(--dur-hover)] hover:text-mute"
                    >
                      Your overview
                    </a>
                  }
                >
                  {/* At 390 the share action beside the name is the one
                      action, so the quieter sign-in link appears only from sm
                      up. */}
                  <a
                    href="/signin"
                    class="no-underline hidden text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink sm:inline"
                  >
                    Sign in
                  </a>
                  <a
                    href="/signin"
                    class="no-underline whitespace-nowrap rounded-control bg-ink px-3.5 py-2 font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90"
                  >
                    Make your own
                  </a>
                </Show>
              </nav>
            </div>
          </Match>

          {/* A policy page or the 404: both stay on the quiet public shell. */}
          <Match when={legal() || notFound()}>
            <div class="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-page py-4">
              <Show
                when={legal()}
                fallback={
                  <a href="/" aria-label="Spotistats home" class="no-underline">
                    <LogoWordmark size={34} />
                  </a>
                }
              >
                <div class="flex min-w-0 items-center gap-2">
                  <a
                    href="/"
                    aria-label="Back to home"
                    class="no-underline text-ink md:hidden"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      class="size-5"
                      aria-hidden="true"
                    >
                      <path d="m15 5-7 7 7 7" />
                    </svg>
                  </a>
                  <a href="/" aria-label="Spotistats home" class="no-underline">
                    <LogoWordmark size={34} />
                  </a>
                  <span class="hidden text-small text-mute md:inline">
                    / {legalName()}
                  </span>
                </div>
              </Show>

              <nav aria-label="Site" class="flex shrink-0 items-center gap-4">
                <Show
                  when={legal()}
                  fallback={
                    <>
                      <a href="/signin" class={navLink}>
                        Sign in
                      </a>
                      <a href="/signin" class={inkButton}>
                        Get started
                      </a>
                    </>
                  }
                >
                  <span class="text-small text-mute md:hidden">{legalName()}</span>
                  <a href="/" class={navLink + " hidden md:inline"}>
                    Back to home
                  </a>
                </Show>
              </nav>
            </div>
          </Match>

          {/* Sign-in, the landing house style and every other public page. */}
          <Match when={true}>
            <div class="mx-auto flex w-full max-w-[1440px] items-center justify-between gap-4 px-page py-4">
              <a href="/" aria-label="Spotistats home" class="no-underline">
                {/* The sign-in reference sets the wordmark alone; every other
                    public page keeps the tiled lockup. */}
                {signIn() ? <LogoWordmark size={34} /> : <LogoLockup size={34} />}
              </a>
              <nav aria-label="Site" class="flex items-center gap-5 text-small">
                {signIn() ? (
                  <a
                    href="/"
                    class="no-underline text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
                  >
                    Back <span class="hidden sm:inline">to home</span>
                  </a>
                ) : (
                  <>
                    {/* The policy links repeat in the footer, which keeps the
                        header on one row at 390 where the sign-in button is the
                        one action. */}
                    <a
                      href="/privacy"
                      class="no-underline hidden text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink sm:inline"
                    >
                      Privacy
                    </a>
                    <a
                      href="/terms"
                      class="no-underline hidden text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink sm:inline"
                    >
                      Terms
                    </a>
                    <a
                      href="/signin"
                      class="no-underline whitespace-nowrap rounded-control border border-line bg-surface px-3.5 py-2 font-semibold text-ink transition-colors duration-[var(--dur-hover)] hover:border-mute/40"
                    >
                      Sign in
                    </a>
                  </>
                )}
              </nav>
            </div>
          </Match>
        </Switch>
      </header>

      <div id="main-content" tabindex="-1" class="page-content flex-1">
        {props.children}
      </div>

      {/* Sign-in, the policies and the 404 end on their own content in the
          reference; the site footer would be a second ending. A public profile
          keeps it. */}
      <Show when={!signIn() && !legal() && !notFound()}>
        <footer class="border-t border-line">
          <div class="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-6 gap-y-2 px-page py-8 text-small text-mute">
            <span class="font-semibold text-ink">Spotistats</span>
            <span>Created by Oscar Beaumont</span>
            <a href="/privacy" class="link-slide hover:text-ink">
              Privacy
            </a>
            <a href="/terms" class="link-slide hover:text-ink">
              Terms
            </a>
            <a href="/security" class="link-slide hover:text-ink">
              Security
            </a>
          </div>
        </footer>
      </Show>
    </div>
  );
}
