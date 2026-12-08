import { useLocation } from "@solidjs/router";
import { For, Show } from "solid-js";

import { useSession } from "~/client/session";
import { Card } from "~/ui/Card";

const tabs = [
  { href: "/settings/profile", label: "Profile" },
  { href: "/settings/connections", label: "Connections" },
  { href: "/settings/data", label: "Data" },
] as const;

/** Settings (T33 owns the full page). */
export default function SettingsPage() {
  const location = useLocation();
  const session = useSession();

  const account = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.account : null;
  };

  const active = () => tabs.find((tab) => location.pathname.startsWith(tab.href));

  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Settings
      </p>
      <h1 class="mt-2 text-h2 text-ink">Your account.</h1>

      <nav aria-label="Settings" class="mt-6 flex gap-1 border-b border-line">
        <For each={tabs}>
          {(tab) => (
            <a
              href={tab.href}
              aria-current={active()?.href === tab.href ? "page" : undefined}
              class={`no-underline relative px-3 py-2 text-body transition-colors duration-[var(--dur-hover)] ${
                active()?.href === tab.href
                  ? "font-semibold text-ink"
                  : "text-mute hover:text-ink"
              }`}
            >
              {tab.label}
            </a>
          )}
        </For>
      </nav>

      <Card class="mt-6 max-w-[62ch]" title={active()?.label ?? "Settings"}>
        <Show
          when={account()}
          fallback={<p class="text-body text-mute">Signed out.</p>}
        >
          {(value) => (
            <div class="space-y-2 text-body">
              <p class="text-mute">
                Signed in as <span class="font-semibold text-ink">{value().displayName}</span>.
              </p>
              <p class="text-small text-mute">
                Profile, connections and data controls arrive with T33.
              </p>
            </div>
          )}
        </Show>
      </Card>
    </main>
  );
}
