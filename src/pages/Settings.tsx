import { useLocation } from "@solidjs/router";
import { createEffect, createSignal, onCleanup } from "solid-js";

import { ConnectionsSection } from "~/components/settings/ConnectionsSection";
import { DataSection } from "~/components/settings/DataSection";
import { ProfileSection } from "~/components/settings/ProfileSection";
import { SettingsSection } from "~/components/settings/SettingsSection";

/**
 * The section a deep link asks for. `/settings` itself is the top of the page,
 * so it does not scroll anywhere.
 */
function sectionForPath(path: string): string | null {
  if (path.startsWith("/settings/profile")) return "account";
  if (path.startsWith("/settings/connections")) return "connections";
  if (path.startsWith("/settings/data")) return "data";

  return null;
}

/**
 * Settings (T33): the account, the public page, the services connected to
 * it, and what happens to the data.
 *
 * One narrow column of sections in that order. Each is a plain heading over
 * one card of divided rows, so no card carries a heading of its own. The deep
 * links scroll to their section. Every section loads its own data, so one
 * slow request never holds up the headings around it.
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

  return (
    <main class="page-enter mx-auto w-full max-w-[760px] px-page py-8 md:py-10">
      <h1 class="text-h2 text-ink">Settings</h1>

      <div class="mt-8 space-y-10 md:mt-10 md:space-y-12">
        {/* Account and Public page share one profile read. */}
        <ProfileSection highlighted={highlighted()} />

        <SettingsSection
          id="connections"
          title="Connections"
          highlighted={highlighted() === "connections"}
        >
          <ConnectionsSection />
        </SettingsSection>

        <SettingsSection
          id="data"
          title="Data and deletion"
          highlighted={highlighted() === "data"}
        >
          <DataSection />
        </SettingsSection>
      </div>
    </main>
  );
}