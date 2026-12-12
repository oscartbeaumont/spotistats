import { createSignal, onSettled } from "solid-js";

import type { ServiceId } from "~/api";
import { api } from "~/client/api";
import { enabledServices } from "~/lib/landing";

import { FinalCta } from "~/components/landing/FinalCta";
import { HeroMosaic } from "~/components/landing/HeroMosaic";
import { CheckIcon } from "~/components/landing/Icons";
import { LandingFooter } from "~/components/landing/LandingFooter";
import { LandingNav } from "~/components/landing/LandingNav";
import { PrivacySection } from "~/components/landing/PrivacySection";
import { ServicePills } from "~/components/landing/ServicePills";
import { StartActions } from "~/components/landing/StartActions";
import { SkipLink } from "~/components/SkipLink";

// "Free and open source" is the eyebrow chip above the headline now, so the
// list only carries the promises the chip does not already make.
const trust = [
  "History is off by default",
  "Export or delete anytime",
] as const;

/**
 * The signed-out home at `/`, which stays the landing page for everyone.
 *
 * A short pitch: a fixture mosaic built from the real Tile and NowPlayingCard,
 * the live service flags, a compact privacy band and the final call to action.
 * The signed-in dashboard lives at `/overview`, so a signed-in visitor who
 * opens the site root still sees the product story rather than their stats.
 *
 * The flags start at the documented defaults (Spotify only) so the server and
 * the first client render agree; `/api/config` refines them after hydration.
 */
export default function LandingPage() {
  const [enabled, setEnabled] = createSignal<readonly ServiceId[]>(["spotify"]);

  onSettled(() => {
    void api
      .config()
      .then((config) => {
        const next = enabledServices(config);

        // Keep the first signal value when the flags match the documented
        // defaults, so the service list does not rebuild identical rows.
        setEnabled((current) =>
          current.length === next.length &&
          current.every((service, index) => service === next[index])
            ? current
            : next,
        );
      })
      .catch(() => {
        // The defaults are the documented pre-launch answer; a failed config
        // request must not blank the page.
      });
  });

  return (
    <div class="flex min-h-dvh flex-col bg-paper">
      <SkipLink />
      <LandingNav />

      <main id="main-content" tabindex="-1" class="page-enter flex-1">
        <section class="mx-auto w-full max-w-[1440px] px-page pb-14 pt-4 md:pb-20 md:pt-14">
          <div class="grid items-center gap-8 md:gap-12 lg:gap-14 xl:grid-cols-[minmax(0,1fr)_640px]">
            <div class="min-w-0">
              {/* The three bars are the product's own equaliser, so the first
                  thing above the headline already reads as live listening. */}
              <p class="mb-4 inline-flex items-center gap-1.5 rounded-pill border border-line bg-surface px-2.5 py-1 text-small font-medium text-ink md:mb-6">
                <span
                  class="flex h-3 items-end justify-between gap-[2px]"
                  aria-hidden="true"
                >
                  <span class="equaliser-bar h-full w-[2px] rounded-pill bg-cobalt" />
                  <span class="equaliser-bar h-full w-[2px] rounded-pill bg-cobalt" />
                  <span class="equaliser-bar h-full w-[2px] rounded-pill bg-cobalt" />
                </span>
                Free and open source
              </p>

              <h1 class="max-w-[15ch] hyphens-auto text-display text-ink">
                Keep a full history of your listening.
              </h1>

              <p class="mt-4 max-w-[560px] text-[0.9375rem] leading-[1.5] text-ink/80 md:mt-6 md:text-[1.25rem]">
                {/* The phone copy is one sentence shorter: the mosaic is the
                    proof of the rest, and it has to reach the first screen. */}
                <span class="md:hidden">
                  Spotify only shows your last 50 plays. Spotistats keeps every
                  one, with your top artists, streaks and listening time.
                </span>
                <span class="hidden md:inline">
                  Spotify only shows your last 50 plays. Turn on history and
                  Spotistats saves every play from then on, with your top
                  artists, tracks, streaks and listening time.
                </span>
              </p>

              <StartActions enabled={enabled()} class="mt-6 md:mt-7" />

              <ul class="flex flex-wrap items-center gap-x-5 gap-y-2 text-small text-mute max-md:hidden md:mt-6">
                {trust.map((item) => (
                  <li class="flex items-center gap-1.5">
                    <CheckIcon class="size-[15px] shrink-0" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>

            <HeroMosaic />
          </div>
        </section>

        <ServicePills enabled={enabled()} />
        <PrivacySection />
        <FinalCta enabled={enabled()} />
      </main>

      <LandingFooter />
    </div>
  );
}
