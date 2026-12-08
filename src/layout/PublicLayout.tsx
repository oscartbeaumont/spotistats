import { useLocation } from "@solidjs/router";
import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { useSession } from "~/client/session";
import { isSignInPath, matchedRoute } from "~/lib/routes";
import { LogoLockup, LogoWordmark } from "~/ui/Logo";

/**
 * The chrome for signed-out pages: the landing page, sign-in, the policies and
 * a public profile. It is deliberately quieter than the app shell so the page
 * itself is the thing you look at.
 *
 * Sign-in is the one public page with somewhere to go back to and no reason to
 * link the policies twice (they sit in its card), so its header is just the
 * wordmark and a Back link, as the reference draws it.
 */
export function PublicLayout(props: { children?: JSX.Element }) {
  const location = useLocation();
  const session = useSession();
  const signIn = () => isSignInPath(location.pathname);
  // A public profile is a shared page before it is a sign-up page: its header
  // is the wordmark and one action, as the reference draws it.
  const profile = () => matchedRoute(location.pathname) === "/@:username";

  return (
    <div class="flex min-h-dvh flex-col bg-paper">
      <header
        class={
          signIn() || profile() ? "public-chrome" : "public-chrome border-b border-line"
        }
      >
        <Show
          when={profile()}
          fallback={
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
          }
        >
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
                {/* At 390 the share action beside the name is the one action,
                    so the quieter sign-in link appears only from sm up. */}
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
        </Show>
      </header>

      <div class="page-content flex-1">{props.children}</div>

      {/* The sign-in card carries its own policy links, so the public footer
          would be a second copy on that screen. */}
      {!signIn() && (
        <footer class="border-t border-line">
          <div class="mx-auto flex w-full max-w-[1440px] flex-wrap items-center gap-x-6 gap-y-2 px-page py-8 text-small text-mute">
            <span class="font-semibold text-ink">Spotistats</span>
            <span>Created by Oscar Beaumont</span>
            <a href="/privacy" class="no-underline hover:text-ink">
              Privacy
            </a>
            <a href="/terms" class="no-underline hover:text-ink">
              Terms
            </a>
            <a href="/security" class="no-underline hover:text-ink">
              Security
            </a>
          </div>
        </footer>
      )}
    </div>
  );
}
