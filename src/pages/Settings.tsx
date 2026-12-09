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
 * There are few enough options to show them as one page. The old side rail and
 * phone tabs are gone; the deep links remain, and each one scrolls to its
 * section. Every section loads its own data, so one slow request never holds
 * up the headings and explanations around it.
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
    `scroll-mt-24 text-[1.375rem] font-semibold leading-tight tracking-[-0.02em] transition-colors duration-300 md:text-[1.625rem] ${
      highlighted() === id ? "text-cobalt" : "text-ink"
    }`;

  return (
    <main class="page-enter mx-auto w-full max-w-[1040px] px-page py-8 md:py-10">
      <h1 class="text-h2 text-ink">Settings</h1>
      <p class="mt-3 max-w-[62ch] text-body text-mute">
        Your account, the services you connect, and what happens to your data.
      </p>

      <div class="mt-10 space-y-16 md:mt-12 md:space-y-20">
        <section id="profile" class="scroll-mt-24" aria-labelledby="settings-profile">
          <h2 id="settings-profile" class={headingClass("profile")}>
            Profile
          </h2>
          <p class="mt-2 max-w-[62ch] text-body text-mute">
            Your name, your public page, and the emails we send you.
          </p>
          <div class="mt-6">
            <ProfileSection />
          </div>
        </section>

        <section id="connections" class="scroll-mt-24" aria-labelledby="settings-connections">
          <h2 id="settings-connections" class={headingClass("connections")}>
            Connections
          </h2>
          <p class="mt-2 max-w-[62ch] text-body text-mute">
            The services linked to your account, what each one can access, and
            whether its history is syncing.
          </p>
          <div class="mt-6">
            <ConnectionsSection />
          </div>
        </section>

        <section id="data" class="scroll-mt-24" aria-labelledby="settings-data">
          <h2 id="settings-data" class={headingClass("data")}>
            Data and deletion
          </h2>
          <p class="mt-2 max-w-[62ch] text-body text-mute">
            Clear your listening history or delete your account.
          </p>
          <div class="mt-6">
            <DataSection />
          </div>
        </section>
      </div>
    </main>
  );
}
