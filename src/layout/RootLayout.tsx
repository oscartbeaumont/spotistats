import { useLocation, useNavigate } from "@solidjs/router";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/solid/dialog";
import { Match } from "effect";
import { createEffect, createSignal, Errored, For, Loading, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Announcement } from "~/components/Announcement";
import { AppError } from "~/components/AppError";
import { ExportProgress } from "~/components/ExportProgress";
import { ProfileSkeleton } from "~/components/ProfileSkeleton";
import { PublicLayout } from "~/components/PublicLayout";
import { Seo } from "~/components/Seo";
import { hasSpotifyCallbackResult, logout } from "~/client/auth";
import { authReady, authStore } from "~/client/storage";
import { isContentPath, isNotFoundPath, isPublicPath, titleForPath } from "~/lib/seo";
import { isDevPath } from "~/lib/routes";
import { createShortcut } from "~/lib/shortcut";
import LoginPage from "~/pages/Login";
import NotFoundPage from "~/pages/NotFound";
import { Button, buttonClass } from "~/ui/Button";

interface NavItem {
  path: string;
  label: string;
  shortcut: string;
}

const navItems: ReadonlyArray<NavItem> = [
  { path: "/", label: "Profile", shortcut: "1" },
  { path: "/favourites/tracks", label: "Favourites", shortcut: "2" },
  { path: "/export", label: "Export Data", shortcut: "3" },
  { path: "/account", label: "Account", shortcut: "4" },
  { path: "/discover", label: "Discover", shortcut: "5" },
];

function LoadingScreen() {
  return <main class="page meta">Loading_</main>;
}

/** The signed-in navigation bar, with the logout control. */
function AppHeader(props: { onLogout: () => void }) {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = createSignal(false);

  createEffect(
    () => location.pathname,
    () => {
      setMenuOpen(false);
    },
  );

  const isActive = (href: string) =>
    Match.value(href).pipe(
      Match.when("/", () => location.pathname === "/"),
      Match.when("/favourites/tracks", () =>
        location.pathname.startsWith("/favourites/"),
      ),
      Match.orElse(() => location.pathname === href),
    );

  const NavLink = (navProps: { item: NavItem; onNavigate?: () => void }) => (
    <a
      href={navProps.item.path}
      class="nav-link"
      aria-current={isActive(navProps.item.path) ? "page" : undefined}
      onClick={navProps.onNavigate}
    >
      {navProps.item.label}
      <span class="ml-2 hidden text-[0.55rem] opacity-50 md:inline" aria-hidden="true">
        Alt+{navProps.item.shortcut}
      </span>
    </a>
  );

  return (
    <header class="relative z-50 flex flex-wrap items-center justify-between gap-3 border-b-4 border-[var(--ink)] bg-[var(--paper)] p-4 sm:fixed sm:inset-x-0 sm:top-0 sm:flex-nowrap sm:p-5">
      <a href="/" class="shrink-0 text-xl font-black uppercase tracking-tighter">
        Spotistats
      </a>

      <nav
        aria-label="Main"
        class="no-scrollbar hidden min-w-0 grow basis-0 items-center gap-2 overflow-x-auto sm:flex"
      >
        <For each={navItems}>
          {(item) => <NavLink item={item} />}
        </For>
      </nav>

      <Dialog open={menuOpen()} onOpenChange={setMenuOpen}>
        <DialogTrigger class={buttonClass("outline", "sm:hidden")}>
          <span aria-hidden="true">☰</span> Menu
        </DialogTrigger>
        <DialogBackdrop />
        <DialogContent>
          <DialogTitle>Menu</DialogTitle>
          <nav aria-label="Main" class="mt-4 grid gap-2">
            <For each={navItems}>
              {(item) => <NavLink item={item} onNavigate={() => setMenuOpen(false)} />}
            </For>
          </nav>
          <DialogClose
            class={buttonClass("ghost", "mt-4 justify-start")}
            onClick={props.onLogout}
          >
            Log out
          </DialogClose>
        </DialogContent>
      </Dialog>

      <Button variant="ghost" class="hidden sm:inline-flex" onClick={props.onLogout}>
        Log out
      </Button>
    </header>
  );
}

export function RootLayout(props: { children?: JSX.Element }) {
  const location = useLocation();
  const navigate = useNavigate();
  const publicPage = () => isPublicPath(location.pathname);
  const contentPage = () => isContentPath(location.pathname);
  const notFoundPage = () => isNotFoundPath(location.pathname);
  // The design system gallery is a development tool: it renders without a
  // session, without SEO tags and without the app chrome.
  const devPage = () => import.meta.env.DEV && isDevPath(location.pathname);

  const canonicalPath = () =>
    location.pathname === "/login" ? "/" : location.pathname;

  const loadingFallback = () =>
    location.pathname === "/" ? <ProfileSkeleton /> : <LoadingScreen />;

  createEffect(
    () => ({
      path: location.pathname,
      status: authStore().status,
      ready: authReady(),
    }),
    ({ path, status, ready }) => {
      if (!ready) return;
      if (typeof window === "undefined") return;
      if (hasSpotifyCallbackResult()) return;
      if (
        status === "authenticated" ||
        isPublicPath(path) ||
        isNotFoundPath(path) ||
        devPage()
      ) {
        return;
      }

      navigate("/login", { replace: true });
    },
  );

  for (const shortcut of navItems) {
    for (const modifier of ["Alt", "Control", "Meta"]) {
      createShortcut([modifier, shortcut.shortcut], () => {
        navigate(shortcut.path);
      });
    }
  }

  return (
    <Show when={!devPage()} fallback={props.children}>
      <Seo
        title={titleForPath(location.pathname)}
        path={canonicalPath()}
        publicPage={publicPage()}
        faq={!contentPage()}
      />
      <Show
        when={contentPage()}
        fallback={
          <Show
            when={authStore().status === "authenticated"}
            fallback={
              <Show
                when={notFoundPage()}
                fallback={
                  <>
                    <Announcement />
                    <LoginPage />
                  </>
                }
              >
                <PublicLayout>
                  <Announcement />
                  <NotFoundPage chrome="public" />
                </PublicLayout>
              </Show>
            }
          >
            <div>
              <AppHeader
                onLogout={() => {
                  logout();
                  navigate("/login");
                }}
              />
              <Announcement offsetForFixedHeader />
              <Errored
                fallback={(error, reset) => (
                  <AppError error={error()} reset={reset} />
                )}
              >
                <Loading fallback={loadingFallback()}>{props.children}</Loading>
              </Errored>
              <ExportProgress />
            </div>
          </Show>
        }
      >
        {props.children}
      </Show>
    </Show>
  );
}
