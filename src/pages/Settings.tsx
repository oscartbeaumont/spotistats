import { useLocation } from "@solidjs/router";
import { For, Match, Switch } from "solid-js";

import { useSession } from "~/client/session";
import { ConnectionsSection } from "~/components/settings/ConnectionsSection";
import { DataSection } from "~/components/settings/DataSection";
import { ProfileSection } from "~/components/settings/ProfileSection";

const tabs = [
  {
    href: "/settings/profile",
    label: "Profile",
    mobileLabel: "Profile",
  },
  {
    href: "/settings/connections",
    label: "Connections",
    mobileLabel: "Connections",
    count: true,
  },
  {
    href: "/settings/data",
    label: "Data and deletion",
    mobileLabel: "Data",
  },
] as const;

/**
 * Settings (T33): the account, the services connected to it, and what happens
 * to the data. One shell with a side rail on desktop and tabs on a phone; each
 * section loads only its own data.
 */
export default function SettingsPage() {
  const location = useLocation();
  const session = useSession();

  /** `/settings` itself is the profile section, so a bare link still works. */
  const active = () => {
    const path = location.pathname;

    if (path.startsWith("/settings/connections")) return 1;
    if (path.startsWith("/settings/data")) return 2;

    return 0;
  };

  const identityCount = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.identities.length : 0;
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <h1 class="text-h2 text-ink">Settings</h1>
      <p class="mt-3 max-w-[62ch] text-body text-mute">
        Your account, the services you connect, and what happens to your data.
      </p>

      <nav
        aria-label="Settings"
        class="mt-6 flex gap-6 border-b border-line md:hidden"
      >
        <For each={tabs}>
          {(tab, index) => (
            <a
              href={tab.href}
              aria-current={active() === index() ? "page" : undefined}
              class={`no-underline relative -mb-px py-3 text-body transition-colors duration-[var(--dur-hover)] ${
                active() === index()
                  ? "font-semibold text-ink after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-ink"
                  : "text-mute hover:text-ink"
              }`}
            >
              {tab.mobileLabel}
            </a>
          )}
        </For>
      </nav>

      <div class="mt-6 md:mt-8 md:grid md:grid-cols-[198px_minmax(0,1fr)] md:gap-8">
        <nav aria-label="Settings sections" class="hidden md:block">
          <ul class="space-y-1">
            <For each={tabs}>
              {(tab, index) => (
                <li>
                  <a
                    href={tab.href}
                    aria-current={active() === index() ? "page" : undefined}
                    class={`no-underline flex items-center gap-2 rounded-control px-3.5 py-2.5 text-body transition-colors duration-[var(--dur-hover)] ${
                      active() === index()
                        ? "bg-surface font-semibold text-ink shadow-[0_1px_2px_rgb(18_18_18_/_0.08)] ring-1 ring-line/70"
                        : "text-mute hover:text-ink"
                    }`}
                  >
                    <span class="min-w-0 flex-1">{tab.label}</span>
                    <ShowCount tab={tab} count={identityCount()} />
                  </a>
                </li>
              )}
            </For>
          </ul>
        </nav>

        <div class="min-w-0">
          <Switch fallback={<ProfileSection />}>
            <Match when={active() === 1}>
              <ConnectionsSection />
            </Match>
            <Match when={active() === 2}>
              <DataSection />
            </Match>
          </Switch>
        </div>
      </div>
    </main>
  );
}

/** The connection count beside "Connections", when there is one. */
function ShowCount(props: {
  tab: (typeof tabs)[number];
  count: number;
}) {
  return (
    <>
      {"count" in props.tab && props.tab.count === true && props.count > 0 ? (
        <span class="rounded-pill bg-prev px-1.5 py-0.5 font-mono text-mono-data leading-none text-mute">
          {props.count}
        </span>
      ) : null}
    </>
  );
}