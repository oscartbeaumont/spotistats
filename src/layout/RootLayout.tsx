import { useLocation, useNavigate } from "@solidjs/router";
import { Match } from "effect";
import { createEffect, Errored, Loading, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { AppError } from "~/components/AppError";
import { ExportProgress } from "~/components/ExportProgress";
import { ProfileSkeleton } from "~/components/ProfileSkeleton";
import { PublicLayout } from "~/components/PublicLayout";
import { Seo } from "~/components/Seo";
import { hasSpotifyCallbackResult, logout } from "~/client/auth";
import { discoveryEnabled } from "~/client/features";
import { authReady, authStore } from "~/client/storage";
import { isContentPath, isNotFoundPath, isPublicPath, titleForPath } from "~/lib/seo";
import { routeKey } from "~/lib/routes";
import LoginPage from "~/pages/Login";
import NotFoundPage from "~/pages/NotFound";
import { createShortcut } from "~/lib/shortcut";

function LoadingScreen() {
  return (
    <main class="app-main p-8 md:p-16 text-sm uppercase tracking-widest text-[#5c5c5c]">
      LOADING_
    </main>
  );
}

/** The signed-in navigation bar, with the logout control. */
function AppHeader(props: {
  linkClass: (href: string) => string;
  onLogout: () => void;
}) {
  const location = useLocation();
  let menu: HTMLDetailsElement | undefined;

  const closeMenu = () => {
    if (menu) menu.open = false;
  };

  // The menu is a shortcut to the links, not a place to stay: close it once the
  // route changes so the next page is not hidden behind an open list. Clicking
  // a link also closes it, which covers links to the page already open.
  createEffect(
    () => location.pathname,
    () => closeMenu(),
  );

  const navLinks = (withLogout: boolean) => (
    <>
      <a href="/" class={props.linkClass("/")}>
        Profile <span class="ml-2 hidden text-[0.6rem] opacity-50 md:inline">Alt+1</span>
      </a>
      <a href="/favourites/tracks" class={props.linkClass("/favourites/tracks")}>
        Favourites <span class="ml-2 hidden text-[0.6rem] opacity-50 md:inline">Alt+2</span>
      </a>
      <a href="/export" class={props.linkClass("/export")}>
        Export Data <span class="ml-2 hidden text-[0.6rem] opacity-50 md:inline">Alt+3</span>
      </a>
      <a href="/account" class={props.linkClass("/account")}>
        Account <span class="ml-2 hidden text-[0.6rem] opacity-50 md:inline">Alt+4</span>
      </a>
      <Show when={discoveryEnabled()}>
        <a href="/discover" class={props.linkClass("/discover")}>
          Discover <span class="ml-2 hidden text-[0.6rem] opacity-50 md:inline">Alt+5</span>
        </a>
      </Show>
      <Show when={withLogout}>
        <button
          onClick={props.onLogout}
          class="shrink-0 self-start py-2 text-left text-xs uppercase tracking-widest font-bold text-[#5c5c5c] transition hover:underline"
        >
          Logout
        </button>
      </Show>
    </>
  );

  return (
    <header class="relative z-50 flex flex-wrap items-center justify-between gap-2 border-b-4 border-[#0a0a0a] bg-[#f0ede8] p-4 sm:fixed sm:left-0 sm:right-0 sm:top-0 sm:flex-nowrap sm:gap-4 sm:p-5">
      <span class="shrink-0 basis-full font-black text-xl tracking-tighter uppercase select-none sm:basis-auto">
        SPOTISTATS
      </span>
      {/* DOM order matches the visual order at every width: on mobile the
          title takes the first row, then the menu on the second. Only one nav
          is visible at a time (display:none removes the other from the
          accessibility tree). */}
      <details
        ref={(element) => (menu = element)}
        class="basis-full sm:hidden"
        onKeyDown={(event) => {
          if (event.key === "Escape") closeMenu();
        }}
      >
        <summary class="inline-flex cursor-pointer list-none items-center gap-2 border-4 border-[#0a0a0a] px-2 py-2 font-black text-[0.65rem] uppercase tracking-wide transition select-none hover:bg-[#0a0a0a] hover:text-[#f0ede8] [&::-webkit-details-marker]:hidden">
          <span aria-hidden="true">☰</span> Menu
        </summary>
        <nav aria-label="Main" onClick={closeMenu} class="flex flex-col gap-2 pt-2">
          {navLinks(true)}
        </nav>
      </details>
      <nav
        aria-label="Main"
        class="no-scrollbar hidden min-w-0 grow basis-0 items-center gap-0 overflow-x-auto sm:flex sm:basis-auto sm:justify-center"
      >
        {navLinks(false)}
      </nav>
      <button
        onClick={props.onLogout}
        class="hidden shrink-0 text-xs uppercase tracking-widest font-bold text-[#5c5c5c] transition hover:underline sm:inline-block"
      >
        Logout
      </button>
    </header>
  );
}

export function RootLayout(props: {
  children?: JSX.Element;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  // The router ignores case and one trailing slash, so `/Account/` is the
  // account page. Route checks and the canonical URL use the same form.
  const path = () => routeKey(location.pathname);
  const publicPage = () => isPublicPath(path());
  const contentPage = () => isContentPath(path());
  const notFoundPage = () => isNotFoundPath(path());

  const canonicalPath = () => (path() === "/login" ? "/" : path());

  const loadingFallback = () =>
    path() === "/" ? <ProfileSkeleton /> : <LoadingScreen />;

  createEffect(
    () => ({
      path: path(),
      status: authStore().status,
      ready: authReady(),
    }),
    ({ path, status, ready }) => {
      // Wait for the client to load the session before redirecting.
      if (!ready) return;

      // Everything below reads the browser's URL and session, so it only runs
      // once the client owns the page.
      if (typeof window === "undefined") return;

      // A Spotify login callback owns the URL until it is consumed.
      if (hasSpotifyCallbackResult()) return;

      // Public routes (the sign-in screen and the policy pages) render signed
      // out, so never bounce them to `/login`. This also stops opening `/`
      // from flashing the sign-in screen and then redirecting to `/login`.
      if (status === "authenticated" || isPublicPath(path) || isNotFoundPath(path)) return;
      navigate("/login", { replace: true });
    },
  );

  const isActive = (href: string) =>
    Match.value(href).pipe(
      Match.when("/", () => path() === "/"),
      Match.when("/favourites/tracks", () => path().startsWith("/favourites/")),
      Match.orElse(() => path() === href),
    );

  const linkClass = (href: string) =>
    `shrink-0 whitespace-nowrap font-black text-[0.65rem] sm:text-sm uppercase px-1 sm:px-4 py-2 tracking-wide transition ${
      isActive(href)
        ? "bg-[#0a0a0a] text-[#f0ede8]"
        : "border-4 border-[#0a0a0a] hover:bg-[#0a0a0a] hover:text-[#f0ede8]"
    }`;

  const go = (path: string) => () => navigate(path);

  // Discovery is flagged, so the shortcut stays registered but does nothing
  // while the feature is off. Gating here rather than at registration keeps the
  // listener in step with the flag without re-binding it.
  const shortcuts: ReadonlyArray<{
    path: string;
    key: string;
    enabled?: () => boolean;
  }> = [
    { path: "/", key: "1" },
    { path: "/favourites/tracks", key: "2" },
    { path: "/export", key: "3" },
    { path: "/account", key: "4" },
    { path: "/discover", key: "5", enabled: discoveryEnabled },
  ];

  for (const shortcut of shortcuts) {
    for (const modifier of ["Alt", "Control", "Meta"]) {
      createShortcut([modifier, shortcut.key], () => {
        if (shortcut.enabled?.() === false) return;
        go(shortcut.path)();
      });
    }
  }

  return (
    <>
      <Seo
        title={titleForPath(path())}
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
              <Show when={notFoundPage()} fallback={<LoginPage />}>
                <PublicLayout>
                  <NotFoundPage chrome="public" />
                </PublicLayout>
              </Show>
            }
          >
            <div>
              <AppHeader
                linkClass={linkClass}
                onLogout={() => {
                  logout();
                  navigate("/login");
                }}
              />
              <Errored fallback={(error, reset) => <AppError error={error()} reset={reset} />}>
                <Loading fallback={loadingFallback()}>{props.children}</Loading>
              </Errored>
              <ExportProgress />
            </div>
          </Show>
        }
      >
        {props.children}
      </Show>
    </>
  );
}
