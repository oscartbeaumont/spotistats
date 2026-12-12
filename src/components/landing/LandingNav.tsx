import { createSignal, onSettled, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { api } from "~/client/api";
import { useSession } from "~/client/session";
import { AccountMenu } from "~/components/AccountMenu";
import { enabledServices } from "~/lib/landing";
import { buttonStyles } from "~/ui/Button";
import { LogoLockup } from "~/ui/Logo";

import { ArrowRightIcon } from "./Icons";
import { SignInDialog } from "./SignInDialog";

/**
 * The landing page's own chrome: the wordmark and the account slot.
 *
 * There are no section links: the page is short enough to scroll, and the
 * sample and sign-in calls to action live in the hero and the final band.
 * The sign-in state comes from the server session snapshot, so the slot never
 * starts as the wrong control; it fades in once hydration has settled, with
 * its space reserved so the logo does not move.
 *
 * Signed out, the button opens the same dialog as the hero and final call to
 * action. The flags start at the documented Spotify default and are refined
 * after hydration, so the server and first client render still agree.
 */
export function LandingNav() {
  const session = useSession();
  const [ready, setReady] = createSignal(false);
  const [enabled, setEnabled] = createSignal<readonly ServiceId[]>(["spotify"]);

  onSettled(() => {
    setReady(true);

    if (session.signedIn()) return;

    void api
      .config()
      .then((config) => {
        const next = enabledServices(config);

        setEnabled((current) =>
          current.length === next.length &&
          current.every((service, index) => service === next[index])
            ? current
            : next,
        );
      })
      .catch(() => {
        // The documented default is enough to keep the sign-in button usable.
      });
  });

  return (
    <header class="relative z-10 pt-[var(--safe-top)]">
      {/* The logo and the account slot wrap onto a second row instead of
          overflowing: at 320px, or with enlarged text, the signed-in slot is
          wider than what is left beside the wordmark. */}
      <div class="mx-auto flex min-h-[60px] w-full max-w-[1440px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-page py-3 md:h-[72px] md:flex-nowrap md:py-0">
        <a href="/" aria-label="Spotistats home" class="touch-target inline-flex shrink-0 items-center no-underline">
          <LogoLockup size={28} class="max-md:gap-2" />
        </a>

        <div
          class="auth-slot ml-auto flex min-h-11 min-w-11 shrink-0 flex-wrap items-center justify-end gap-2"
          data-ready={ready()}
        >
          <Show
            when={session.signedIn()}
            fallback={
              <SignInDialog
                enabled={enabled()}
                trigger={(triggerProps) => (
                  <button
                    {...triggerProps}
                    type="button"
                    class="no-underline inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-control bg-ink px-3.5 text-small font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90 md:h-10 md:px-4"
                  >
                    <span class="max-md:hidden">Sign in</span>
                    <span class="md:hidden">Sign in</span>
                    <ArrowRightIcon class="size-4 md:hidden" />
                  </button>
                )}
              />
            }
          >
            <div class="flex items-center gap-2">
              {/* The marketing page stays the site root for everyone, so a
                  signed-in visitor needs a visible way back to their stats
                  rather than only the avatar menu. Cobalt is the page's one
                  primary action here, so the eye lands on it before the
                  avatar. */}
              <a
                href="/overview"
                class={buttonStyles(
                  "primary",
                  "md",
                  "group gap-2 pl-4 pr-3.5 no-underline shadow-[0_6px_16px_-4px_rgb(47_75_255_/_0.45)] hover:shadow-[0_8px_20px_-4px_rgb(47_75_255_/_0.55)]",
                )}
              >
                Open your stats
                <ArrowRightIcon class="size-4 transition-transform duration-[var(--dur-hover)] group-hover:translate-x-0.5" />
              </a>
              <AccountMenu />
            </div>
          </Show>
        </div>
      </div>
    </header>
  );
}
