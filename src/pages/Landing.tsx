import { useSearchParams } from "@solidjs/router";
import { createSignal, onCleanup, onSettled, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { api } from "~/client/api";
import { enabledServices } from "~/lib/landing";

import { Faq } from "~/components/landing/Faq";
import { Features } from "~/components/landing/Features";
import { FinalCta } from "~/components/landing/FinalCta";
import { HeroMosaic } from "~/components/landing/HeroMosaic";
import { CheckIcon } from "~/components/landing/Icons";
import { HowItWorks } from "~/components/landing/HowItWorks";
import { LandingFooter } from "~/components/landing/LandingFooter";
import { LandingNav } from "~/components/landing/LandingNav";
import { PrivacySection } from "~/components/landing/PrivacySection";
import { SampleOverview } from "~/components/landing/SampleOverview";
import { ServicePills } from "~/components/landing/ServicePills";
import { StartActions } from "~/components/landing/StartActions";
import { SkipLink } from "~/components/SkipLink";

const trust = [
  "Free and open source",
  "History is opt-in",
  "Delete it all anytime",
] as const;

/**
 * The signed-out home.
 *
 * Everything above the services strip is a pitch: a fixture mosaic built from
 * the real Tile and NowPlayingCard, then the live service flags, then the
 * product in three sections. `?sample=1` swaps the pitch for a read-only
 * overview drawn from the fixture in `src/lib/previewInsights.ts`.
 *
 * The flags start at the documented defaults (Spotify only) so the server and
 * the first client render agree; `/api/config` refines them after hydration.
 */
export default function LandingPage() {
  const [params] = useSearchParams();
  const [enabled, setEnabled] = createSignal<readonly ServiceId[]>(["spotify"]);

  const sample = () => params.sample === "1";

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

    // Older engines have no view timeline. There, the same cards fade in from
    // an IntersectionObserver instead; with reduced motion they simply show.
    if (
      typeof CSS === "undefined" ||
      CSS.supports("animation-timeline: view()") ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    const cards = Array.from(document.querySelectorAll<HTMLElement>(".reveal"));
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;

          entry.target.setAttribute("data-revealed", "");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );

    for (const card of cards) {
      card.setAttribute("data-reveal", "");
      observer.observe(card);
    }

    onCleanup(() => observer.disconnect());
  });

  return (
    <div class="flex min-h-dvh flex-col bg-paper">
      <SkipLink />
      <LandingNav />

      <Show
        when={sample()}
        fallback={
          <main id="main-content" tabindex="-1" class="page-enter flex-1">
            <section class="mx-auto w-full max-w-[1440px] px-page pb-14 pt-8 md:pb-20 md:pt-14">
              <div class="grid items-center gap-12 lg:gap-14 xl:grid-cols-[minmax(0,1fr)_640px]">
                <div class="min-w-0">
                  <p class="inline-flex items-center gap-2 rounded-pill border border-line bg-surface py-1.5 pl-1.5 pr-3 text-small text-ink">
                    <span class="rounded-pill bg-butter px-2 py-0.5 text-[0.75rem] font-bold">
                      New
                    </span>
                    Weekly stats and a story for every month
                  </p>

                  <h1 class="mt-7 max-w-[15ch] hyphens-auto text-display text-ink">
                    Your listening, kept and explained.
                  </h1>

                  <p class="mt-6 max-w-[560px] text-[0.9375rem] leading-[1.5] text-ink/80 md:text-[1.25rem]">
                    Streaming apps only remember your last few plays. Spotistats
                    keeps the whole story, then turns it into stats you'll
                    actually want to look at.
                  </p>

                  <StartActions enabled={enabled()} class="mt-7" />

                  <ul class="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2 text-small text-mute">
                    {trust.map((item, index) => (
                      <li
                        class={`flex items-center gap-1.5 ${index === 2 ? "max-md:hidden" : ""}`}
                      >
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
            <Features />
            <HowItWorks />
            <PrivacySection />
            <Faq />
            <FinalCta enabled={enabled()} />
          </main>
        }
      >
        <SampleOverview enabled={enabled()} />
      </Show>

      <LandingFooter />
    </div>
  );
}
