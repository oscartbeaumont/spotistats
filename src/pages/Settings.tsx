import { useLocation } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import { ConnectionsSection } from "~/components/settings/ConnectionsSection";
import { DataSection } from "~/components/settings/DataSection";
import { ProfileSection } from "~/components/settings/ProfileSection";

/**
 * The section a deep link asks for. `/settings` itself is the top of the page,
 * so it does not scroll anywhere.
 */
function sectionForPath(path: string): string | null {
  if (path.startsWith("/settings/profile")) return "profile";
  if (path.startsWith("/settings/connections")) return "connections";
  if (path.startsWith("/settings/data")) return "data";

  return null;
}

/**
 * Settings (T33): the account, the services connected to it, and what happens
 * to the data.
 *
 * One narrow column: each area is a plain heading over one card of divided
 * rows (Profile adds a second card for the public page). The deep links
 * scroll to their section. Every section loads its own data, so one slow
 * request never holds up the headings around it.
 */
export default function SettingsPage() {
  const location = useLocation();
  const [highlighted, setHighlighted] = createSignal<string | null>(null);

  let highlightTimer: ReturnType<typeof setTimeout> | undefined;

  onCleanup(() => clearTimeout(highlightTimer));

  createEffect(
    () => location.pathname,
    (path) => {
      const id = sectionForPath(path);

      if (id === null) return;

      // The tab bar used to change what was rendered; now the link only moves
      // the page. A brief tint says the section arrived.
      document.getElementById(id)?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      });
      setHighlighted(id);
      clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => setHighlighted(null), 2_000);
    },
  );

  const headingClass = (id: string) =>
    `text-[1.125rem] font-semibold leading-tight tracking-[-0.01em] transition-colors duration-300 ${
      highlighted() === id ? "text-cobalt" : "text-ink"
    }`;

  return (
    <main class="page-enter mx-auto w-full max-w-[760px] px-page py-8 md:py-10">
      <h1 class="text-h2 text-ink">Settings</h1>

      <div class="mt-8 space-y-10 md:mt-10 md:space-y-12">
        <section id="profile" class="scroll-mt-24 space-y-3" aria-labelledby="settings-profile">
          <h2 id="settings-profile" class={headingClass("profile")}>
            Profile
          </h2>
          <ProfileSection />
        </section>

        <section id="connections" class="scroll-mt-24 space-y-3" aria-labelledby="settings-connections">
          <h2 id="settings-connections" class={headingClass("connections")}>
            Connections
          </h2>
          <ConnectionsSection />
        </section>

        <section id="data" class="scroll-mt-24 space-y-3" aria-labelledby="settings-data">
          <h2 id="settings-data" class={headingClass("data")}>
            Data and deletion
          </h2>
          <DataSection />
        </section>
      </div>
    </main>
  );
}
