import { useLocation, useNavigate } from "@solidjs/router";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/solid/menu";
import { Predicate } from "effect";
import { For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { api, apiFailureMessage } from "~/client/api";
import { captureError, resetAnalytics } from "~/client/analytics";
import { nowPlaying, nowPlayingVisible } from "~/client/nowPlaying";
import { loadProfileUsername, profileUsername } from "~/client/profile";
import { useSession } from "~/client/session";
import { MiniPlayer } from "~/components/MiniPlayer";
import { SkipLink } from "~/components/SkipLink";
import { UnseenJobs } from "~/components/UnseenJobs";
import { unseenCount } from "~/client/unseen";
import { Avatar } from "~/ui/Avatar";
import { LogoLockup } from "~/ui/Logo";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { toast } from "~/ui/Toast";

/**
 * The signed-in chrome: a top bar on desktop, a top bar plus a tab bar on a
 * phone, and the mini now-playing strip above the tabs.
 *
 * The bars sit outside the `.page-content` element that a page transition
 * names, so they stay put while the page moves (DESIGN.md → Motion).
 */

interface Tab {
  readonly href: string;
  readonly label: string;
  readonly section: string;
  /** A thunk so the icon's JSX is built inside a render, never at module load. */
  readonly icon: () => JSX.Element;
}

const HomeIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="size-6" aria-hidden="true">
    <path d="M3 10.5 12 3l9 7.5" />
    <path d="M5 9.5V21h14V9.5" />
  </svg>
);

const TrendIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="size-6" aria-hidden="true">
    <path d="m3 17 6-6 4 4 8-9" />
    <path d="M15 6h6v6" />
  </svg>
);

const LibraryIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" class="size-6" aria-hidden="true">
    <path d="M5 4v16M10 4v16M15 4v16M20 4v16" />
  </svg>
);

const SettingsIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" class="size-6" aria-hidden="true">
    <circle cx="12" cy="12" r="3.2" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.7 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.09A1.7 1.7 0 0 0 20.96 10H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
  </svg>
);

const SearchIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" class="size-4" aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
);

/** The desktop tabs, in the order DESIGN.md lists them. */
const desktopTabs: ReadonlyArray<Omit<Tab, "icon">> = [
  { href: "/", label: "Overview", section: "overview" },
  { href: "/top/tracks", label: "Top music", section: "top" },
  { href: "/library", label: "Library", section: "library" },
  { href: "/settings", label: "Settings", section: "settings" },
];

/** The phone tabs, drawn with an icon and a label. */
const mobileTabs: ReadonlyArray<Tab> = [
  // Thunks, not elements: module-level JSX would be built outside a render
  // (and outside the server's hydration context) before any page exists.
  { href: "/", label: "Overview", section: "overview", icon: () => <HomeIcon /> },
  { href: "/top/tracks", label: "Top", section: "top", icon: () => <TrendIcon /> },
  { href: "/library", label: "Library", section: "library", icon: () => <LibraryIcon /> },
  { href: "/settings", label: "Settings", section: "settings", icon: () => <SettingsIcon /> },
];

/** Which tab a URL belongs to; a job or transfer page stays in Library. */
function sectionFor(pathname: string): string {
  if (pathname === "/") return "overview";
  if (pathname.startsWith("/top")) return "top";
  if (pathname.startsWith("/library")) return "library";
  if (pathname.startsWith("/settings")) return "settings";

  return "";
}

/** "1m ago" for the sources chip, without pulling in a date library. */
export function syncedLabel(lastSyncAt: number | null | undefined, now = Date.now()): string {
  if (lastSyncAt === null || lastSyncAt === undefined) return "not synced yet";

  const minutes = Math.max(0, Math.round((now - lastSyncAt) / 60_000));

  if (minutes < 1) return "synced just now";
  if (minutes < 60) return `synced ${minutes}m ago`;

  const hours = Math.round(minutes / 60);

  if (hours < 24) return `synced ${hours}h ago`;

  return `synced ${Math.round(hours / 24)}d ago`;
}

/**
 * The avatar menu: Settings, the public profile when the account has a
 * username, and Sign out. The account itself is the trigger.
 */
function AccountMenu() {
  const session = useSession();
  const navigate = useNavigate();

  // The public profile is opt-in; the item appears only once there is a name
  // to open. One cached read serves both the desktop and the phone menu.
  onSettled(() => {
    void loadProfileUsername();
  });

  const account = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.account : null;
  };

  const signOut = async () => {
    try {
      await api.logout();
    } catch (error) {
      // A 401 means the cookie is already gone, so the client may sign out.
      // Anything else (a dropped connection, a 5xx) leaves the HttpOnly cookie
      // valid: clearing the UI would only pretend, and the next visit would
      // still be signed in.
      if (!Predicate.isTagged(error, "Unauthorized")) {
        captureError(error);
        toast("Couldn't sign you out", {
          description: apiFailureMessage(error),
        });

        return;
      }
    }

    resetAnalytics();
    session.clear();
    navigate("/");
  };

  return (
    <Show when={account()}>
      {(value) => (
        <Menu
          onAction={(action) => {
            if (action === "signout") void signOut();
          }}
        >
          <MenuTrigger
            aria-label={`Account menu for ${value().displayName}`}
            class="grid size-11 shrink-0 place-items-center rounded-pill border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
          >
            <Avatar
              name={value().displayName}
              src={value().avatarUrl}
              size="sm"
            />
          </MenuTrigger>
          <MenuContent class="min-w-56 rounded-tile border border-line bg-surface p-1.5 font-sans text-body shadow-[0_18px_40px_rgb(18_18_18_/_0.16)]">
            <p class="px-3 py-2 text-small text-mute">{value().displayName}</p>
            <MenuSeparator class="my-1 h-px bg-line" />
            <MenuItem
              value="settings"
              class="no-underline cursor-pointer rounded-control px-3 py-2 outline-none data-highlighted:bg-prev"
              render={(props) => (
                <a {...props} href="/settings">
                  Settings
                </a>
              )}
            >
              Settings
            </MenuItem>
            <Show when={profileUsername()}>
              {(name) => (
                <MenuItem
                  value="profile"
                  class="no-underline cursor-pointer rounded-control px-3 py-2 outline-none data-highlighted:bg-prev"
                  render={(props) => (
                    <a {...props} href={`/@${name()}`}>
                      Your profile
                    </a>
                  )}
                >
                  Your profile
                </MenuItem>
              )}
            </Show>
            <MenuSeparator class="my-1 h-px bg-line" />
            <MenuItem
              value="signout"
              class="no-underline cursor-pointer rounded-control px-3 py-2 text-down outline-none data-highlighted:bg-down-bg"
            >
              Sign out
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </Show>
  );
}

/** The sources link: what is connected, and how fresh the last sync is. */
function SourcesChip() {
  const session = useSession();

  const identities = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.identities : [];
  };

  const latest = () => {
    const values = identities().flatMap((identity) =>
      identity.lastSyncAt === null ? [] : [identity.lastSyncAt],
    );

    return values.length === 0 ? null : Math.max(...values);
  };

  const label = () =>
    identities().length === 0
      ? "No sources yet"
      : `Sources · ${syncedLabel(latest())}`;

  return (
    <a
      href="/settings/connections"
      class="no-underline hidden items-center gap-2 rounded-pill border border-line bg-surface py-1 pl-1 pr-3 text-small text-mute transition-colors duration-[var(--dur-hover)] hover:border-mute/40 hover:text-ink lg:inline-flex"
    >
      <Show
        when={identities()[0]}
        fallback={
          <span class="grid size-7 place-items-center rounded-pill bg-prev text-ink" aria-hidden="true">
            +
          </span>
        }
      >
        {(identity) => <ServiceIcon service={identity().service} size="sm" />}
      </Show>
      <span>{label()}</span>
    </a>
  );
}

/** The search field, a placeholder until the command palette lands. */
function SearchButton() {
  return (
    <button
      type="button"
      aria-label="Search, jump or run a command (coming soon)"
      onClick={() =>
        toast("Search is coming soon", {
          description: "For now, use the tabs to move around.",
        })
      }
      class="hidden min-h-10 w-72 items-center gap-2 rounded-control border border-line bg-surface px-3 py-2 text-left text-small text-mute transition-colors duration-[var(--dur-hover)] hover:border-mute/40 hover:text-ink lg:flex"
    >
      <SearchIcon />
      <span class="flex-1 truncate">Search, jump or run…</span>
      <kbd class="rounded-[5px] border border-line bg-paper px-1.5 font-mono text-mono-data text-mute">
        ⌘K
      </kbd>
    </button>
  );
}

/**
 * Whether the phone's mini player is on screen. It hides itself while the
 * Overview's full card is visible, so the reserved space follows the same
 * answer.
 */
const miniPlayerVisible = () =>
  nowPlaying() !== null && !nowPlayingVisible();

/** The name a badged tab reads out, so the dot is not a silent decoration. */
function badgeLabel(count: number): string | undefined {
  if (count === 0) return undefined;

  return `Library, ${count} finished job${count === 1 ? "" : "s"} to look at`;
}

/** One desktop tab, with the shared pill on the active one. */
function DesktopTab(props: { tab: Omit<Tab, "icon">; active: boolean }) {
  const unseen = () => (props.tab.section === "library" ? unseenCount() : 0);

  return (
    <a
      href={props.tab.href}
      aria-current={props.active ? "page" : undefined}
      aria-label={badgeLabel(unseen())}
      data-section={props.tab.section}
      class={`no-underline relative rounded-control px-3.5 py-2 text-body transition-colors duration-[var(--dur-hover)] ${
        props.active ? "text-ink" : "text-mute hover:text-ink"
      }`}
    >
      <Show when={props.active}>
        {/* The shared element: it slides between tabs on a page change. */}
        <span
          aria-hidden="true"
          class="nav-pill-desktop absolute inset-0 -z-10 rounded-control border border-line bg-surface"
        />
      </Show>
      {props.tab.label}
      <Show when={unseen() > 0}>
        <span class="ml-1.5 inline-block size-1.5 rounded-pill bg-cobalt align-middle" aria-hidden="true" />
      </Show>
    </a>
  );
}

export function AppShell(props: { children?: JSX.Element }) {
  const location = useLocation();
  const section = () => sectionFor(location.pathname);

  /*
   * A focused flow owns the phone screen: a Cancel link instead of the avatar
   * menu, no tab bar and no mini player, as merge-mobile.png and
   * transfer-mobile.png draw them. On desktop every one stays inside the full
   * chrome.
   */
  const focusedCancel = (): string | null => {
    const path = location.pathname;

    if (path.startsWith("/settings/connections/merge")) {
      return "/settings/connections";
    }

    // The transfer wizard and a job page both belong to the Library.
    if (path === "/library/transfer" || path.startsWith("/library/jobs/")) {
      return "/library";
    }

    return null;
  };

  const focused = () => focusedCancel() !== null;

  // A library flow ends in its own sticky action bar, so it needs no reserved
  // space; the merge screen keeps the page's usual bottom padding.
  const pageBottom = () =>
    !focused()
      ? miniPlayerVisible()
        ? "pb-[calc(128px+var(--safe-bottom))]"
        : "pb-[calc(64px+var(--safe-bottom))]"
      : location.pathname.startsWith("/library")
        ? "pb-0"
        : "pb-8";

  return (
    <div class="flex min-h-dvh flex-col bg-paper">
      <SkipLink />
      <header class="app-chrome-desktop sticky top-0 z-40 hidden border-b border-line bg-paper/95 pt-[var(--safe-top)] backdrop-blur-sm md:block">
        <div class="mx-auto flex min-h-[72px] w-full max-w-[1440px] items-center gap-6 px-page">
          <a href="/" aria-label="Spotistats home" class="no-underline shrink-0">
            <LogoLockup size={34} />
          </a>
          <nav aria-label="Main" class="flex items-center gap-1">
            <For each={desktopTabs}>
              {(tab) => (
                <DesktopTab tab={tab} active={section() === tab.section} />
              )}
            </For>
          </nav>
          <div class="ml-auto flex items-center gap-2.5">
            <SearchButton />
            <SourcesChip />
            <AccountMenu />
          </div>
        </div>
      </header>

      {/* The phone's top bar keeps only the wordmark and the avatar. */}
      <header class="app-chrome-mobile sticky top-0 z-40 flex min-h-14 items-center justify-between border-b border-line bg-paper/95 px-page pt-[var(--safe-top)] backdrop-blur-sm md:hidden">
        <a href="/" aria-label="Spotistats home" class="no-underline">
          <LogoLockup size={26} />
        </a>
        <Show
          when={focused()}
          fallback={<AccountMenu />}
        >
          <a
            href={focusedCancel() ?? "/"}
            class="no-underline text-small text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
          >
            Cancel
          </a>
        </Show>
      </header>

      <UnseenJobs />

      <div
        id="main-content"
        tabindex="-1"
        class={`page-content flex-1 md:pb-0 ${pageBottom()}`}
      >
        {props.children}
      </div>

      <Show when={!focused()}>
        <div class="fixed inset-x-0 bottom-[calc(60px+var(--safe-bottom))] z-40 pl-[var(--safe-left)] pr-[var(--safe-right)] md:hidden">
          <MiniPlayer />
        </div>
      </Show>

      <nav
        aria-label="Main"
        class={`app-tabbar fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-line bg-paper pb-[var(--safe-bottom)] pl-[var(--safe-left)] pr-[var(--safe-right)] md:hidden ${
          focused() ? "hidden" : ""
        }`}
      >
        <For each={mobileTabs}>
          {(tab) => {
            const active = () => section() === tab.section;

            return (
              <a
                href={tab.href}
                aria-current={active() ? "page" : undefined}
                aria-label={badgeLabel(tab.section === "library" ? unseenCount() : 0)}
                class={`no-underline relative flex min-h-[60px] flex-col items-center justify-center gap-1 text-[0.6875rem] leading-none transition-colors duration-[var(--dur-hover)] ${
                  active() ? "text-ink" : "text-mute"
                }`}
              >
                <span class="relative">
                  <Show when={active()}>
                    <span
                      aria-hidden="true"
                      class="nav-pill-mobile absolute -inset-x-2.5 -inset-y-1.5 -z-10 rounded-control bg-prev"
                    />
                  </Show>
                  {tab.icon()}
                  <Show when={tab.section === "library" && unseenCount() > 0}>
                    <span
                      aria-hidden="true"
                      class="absolute -right-1 -top-0.5 size-2 rounded-pill bg-cobalt ring-2 ring-paper"
                    />
                  </Show>
                </span>
                {tab.label}
              </a>
            );
          }}
        </For>
      </nav>
    </div>
  );
}
