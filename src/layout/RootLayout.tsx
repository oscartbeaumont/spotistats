import {
  useIsRouting,
  useLocation,
  useNavigate,
  usePreloadRoute,
} from "@solidjs/router";
import { createEffect, Errored, Loading, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { capture } from "~/client/analytics";
import {
  clearSessionExpired,
  expiredSignInPath,
  sessionExpired,
} from "~/client/bootstrap";
import { useSession } from "~/client/session";
import { AppError } from "~/components/AppError";
import { FirstSyncWatcher } from "~/components/FirstSyncWatcher";
import { Seo } from "~/components/Seo";
import { AppShell } from "~/layout/AppShell";
import { PublicLayout } from "~/layout/PublicLayout";
import {
  isAppPath,
  isBarePath,
  isDevPath,
  isPublicPath,
  isSignInPath,
  matchedRoute,
  pageNameFor,
  requiresSession,
  routeKey,
  signInPath,
} from "~/lib/routes";
import {
  markRouteReady,
  resetRouteReady,
  whenRouteReady,
} from "~/lib/routeReady";
import { pageSeoFor } from "~/lib/seo";
import { runViewTransition } from "~/lib/viewTransition";
import { Skeleton } from "~/ui/Skeleton";
import SignInPage from "~/pages/SignIn";

/** The section a tab switch stays inside, where the page updates in place. */
function tabSection(path: string): string | null {
  const key = routeKey(path);

  if (key.startsWith("/top/")) return "top";

  if (key === "/settings" || key.startsWith("/settings/")) return "settings";

  return null;
}

/**
 * Whether two URLs are tabs of the same screen: the Top kinds and the Settings
 * subpages. Those change the content inside one mounted page, so a page-level
 * view transition would snapshot over the update instead of letting it land.
 */
function sameTabSection(from: string, to: string): boolean {
  const section = tabSection(from);

  return section !== null && section === tabSection(to);
}

/**
 * The page identity a rendered route belongs to. Tabs of one screen (the Top
 * kinds, the Settings subpages) share an identity so they keep updating in
 * place; every other page gets its own, so the route marker remounts whenever
 * the routed content does.
 */
function routeIdentity(path: string): string {
  const section = tabSection(path);

  return section === null ? (matchedRoute(path) ?? path) : `section:${section}`;
}

/**
 * Marks the routed page as rendered once it is actually in the DOM.
 *
 * It lives inside the `<Loading>` boundary so a lazy route suspends before
 * this component is ever created: mounting therefore means the page (not its
 * skeleton) is what the next frame will capture.
 */
function RouteReady(props: { children?: JSX.Element }) {
  onSettled(markRouteReady);

  return props.children;
}

/**
 * The resolved route, rebuilt when the page identity changes. The rebuild is
 * what gives each navigation a fresh readiness marker; a tab that stays inside
 * one section keeps both the page and its marker mounted.
 */
function Routed(props: { children?: JSX.Element }) {
  const location = useLocation();

  return (
    <Show keyed when={routeIdentity(location.pathname)}>
      <RouteReady>{props.children}</RouteReady>
    </Show>
  );
}

/**
 * The destination of the anchor under an event, or `null` when the event is
 * not a plain same-tab link (a new tab, a download, an external link).
 */
function linkUrl(target: EventTarget | null): URL | null {
  if (!(target instanceof Element)) return null;

  const anchor = target.closest("a");

  if (!(anchor instanceof HTMLAnchorElement)) return null;
  if (anchor.target !== "" && anchor.target !== "_self") return null;
  if (anchor.hasAttribute("download")) return null;

  const rel = anchor.getAttribute("rel")?.split(/\s+/) ?? [];

  if (rel.includes("external")) return null;

  const href = anchor.getAttribute("href");

  if (href === null || href === "") return null;
  if (href.startsWith("#")) return null;

  const url = new URL(href, window.location.href);

  return url.origin === window.location.origin ? url : null;
}

/**
 * Navigation with a View Transition (DESIGN.md → Motion).
 *
 * The router does not expose a transition hook, so a plain left-click on a
 * same-origin link is taken over: the update runs inside
 * `document.startViewTransition`, and the chrome stays put because only the
 * page wrapper is named. Modified clicks, downloads, new tabs, external links
 * and same-page hash changes keep their normal behaviour; reduced motion
 * returns before a transition starts.
 *
 * The update callback resolves only once the routed page has rendered. Until
 * then the browser keeps the old page's snapshot on screen, so the incoming
 * snapshot is the page and never the lazy-route skeleton that briefly replaces
 * it. The router's own commit still runs while the callback is pending (it
 * does not need the animation); it must not be awaited directly, because its
 * routing state stays busy until this same transition resolves.
 *
 * A tab inside the current section is left to the router: its content updates
 * in place, and snapshotting the page would only animate a stale frame.
 */
function interceptNavigation(
  event: MouseEvent,
  navigate: ReturnType<typeof useNavigate>,
  preload: ReturnType<typeof usePreloadRoute>,
): void {
  if (event.defaultPrevented) return;
  if (event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const url = linkUrl(event.target);

  if (url === null) return;
  if (url.origin !== window.location.origin) return;

  // Only real pages are client navigations. An OAuth start, an export and a
  // static file must reach the server, which the router's own link handler
  // would not do, so take the click over and hand it to the browser.
  if (!isAppPath(url.pathname)) {
    event.preventDefault();
    window.location.assign(url.toString());

    return;
  }

  // A public profile is server-rendered with its own meta tags and embedded
  // view. It has no public JSON endpoint to re-read on the client, so a
  // client navigation would keep the previous page's snapshot; a document
  // load is the correct, cacheable path (and what a shared link uses).
  if (matchedRoute(url.pathname) === "/@:username") {
    event.preventDefault();
    window.location.assign(url.toString());

    return;
  }

  // A hash or query change on the same page is not a page change.
  if (
    url.pathname === window.location.pathname &&
    url.search === window.location.search
  ) {
    return;
  }

  // Let the router update the current page in place.
  if (sameTabSection(window.location.pathname, url.pathname)) return;

  event.preventDefault();

  // Warm the target route's code while the click is processed. The transition
  // does not depend on it: the readiness wait covers a cold load too.
  try {
    preload(`${url.pathname}${url.search}`);
  } catch {
    // Preloading is an optimisation; a failure must never strand the click.
  }

  // A query-only change updates the mounted page in place, so there is no new
  // route to wait for and the readiness marker never remounts.
  const pageChange = url.pathname !== window.location.pathname;

  void runViewTransition(
    async () => {
      if (pageChange) resetRouteReady();

      navigate(`${url.pathname}${url.search}${url.hash}`);

      if (!pageChange) return;

      // Hold the old page snapshot until the routed page is in the DOM. The
      // router commits inside this callback; its own routing state stays busy
      // until the transition resolves, so that state is deliberately not
      // awaited. A route that never reports back is bounded by the timeout.
      await whenRouteReady();
    },
    "forward",
    "page",
  );
}

/** The shape a page-load skeleton takes: the page's title, then content. */
function PageSkeleton() {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8">
      <Skeleton class="h-4 w-40" />
      <Skeleton class="mt-4 h-12 w-2/3" />
      <Skeleton class="mt-8 h-48 w-full" />
    </main>
  );
}

/**
 * Marks the document for the length of the first page's entrance.
 *
 * The staggered section entrance (motion.css) must not run inside a page
 * transition: the incoming page would be snapshotted mid-animation, and the
 * transition would show that frozen frame. A client navigation already
 * animates the page, so only the document load asks for it.
 *
 * The marker is dropped as soon as the router commits a later page too, so a
 * quick navigation during the first 700ms cannot snapshot a half-entered page.
 */
function PageEntrance() {
  const location = useLocation();
  let navigated = false;

  createEffect(
    () => location.pathname,
    () => {
      if (!navigated) {
        navigated = true;

        return;
      }

      if (typeof document !== "undefined") {
        document.documentElement.removeAttribute("data-page-enter");
      }
    },
  );

  onSettled(() => {
    if (typeof document === "undefined") return;

    // `Document` writes this marker into the server HTML so the first paint
    // already has the sections where the entrance starts. It only has to go:
    // a client navigation animates the page with a view transition, and the
    // sections of the incoming page must not fade up inside that snapshot.
    const root = document.documentElement;

    const timer = window.setTimeout(() => {
      root.removeAttribute("data-page-enter");
    }, 700);

    return () => window.clearTimeout(timer);
  });

  return null;
}

/**
 * Starts loading the route an app link points at on pointerdown, a click or
 * so before the navigation asks for it. It only warms the lazy component: the
 * navigation itself never waits on this.
 */
function warmRoute(
  event: PointerEvent,
  preload: ReturnType<typeof usePreloadRoute>,
): void {
  if (event.button !== 0) return;

  const url = linkUrl(event.target);

  if (url === null || !isAppPath(url.pathname)) return;
  if (sameTabSection(window.location.pathname, url.pathname)) return;

  try {
    preload(`${url.pathname}${url.search}`);
  } catch {
    // A speculative load must never break the interaction it anticipated.
  }
}

/**
 * Acknowledges an in-flight navigation.
 *
 * The router holds the location write until the next lazy route has loaded;
 * on a slow chunk that wait is a second or more. Reading `useIsRouting` gives
 * Solid the pending reader it asks for (its SILENT_HOLD diagnostic) and the
 * line makes the wait visible. The fade is delayed, so a fast navigation never
 * flashes it.
 */
function RoutePending() {
  const isRouting = useIsRouting();

  return (
    <Show when={isRouting()}>
      <div class="route-progress bg-cobalt" aria-hidden="true" />
    </Show>
  );
}

/** Mounts the listeners that turn link navigation into a transition. */
function RouteTransitions() {
  const navigate = useNavigate();
  const preload = usePreloadRoute();

  onSettled(() => {
    // Capture phase: the router installs its own document listener when it
    // mounts, and it would otherwise handle the click (and mark it
    // `defaultPrevented`) before this one sees it.
    document.addEventListener(
      "click",
      (event) => interceptNavigation(event, navigate, preload),
      { capture: true },
    );
    document.addEventListener(
      "pointerdown",
      (event) => warmRoute(event, preload),
      { capture: true, passive: true },
    );
  });

  return null;
}

export function RootLayout(props: { children?: JSX.Element }) {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useSession();

  const path = () => location.pathname;
  const signedIn = () => session.signedIn();

  // The design system gallery is a development tool: it renders without a
  // session, without SEO tags and without the app chrome.
  const devPage = () => import.meta.env.DEV && isDevPath(path());

  // Pages that own the whole viewport (the story) draw their own chrome.
  const bare = () => isBarePath(path());

  // The landing owns its chrome whether or not there is a session; the sample
  // overview is a public page but joins the app shell once signed in.
  const landing = () => path() === "/";

  // Public pages other than the landing and the overview keep the public shell
  // even for a signed-in visitor.
  const publicOnly = () =>
    isPublicPath(path()) && !landing() && path() !== "/overview";

  // A protected page opened without a session (a client navigation after the
  // cookie expired). The server redirects a direct request; this catches the
  // in-page case.
  //
  // A 401 mid-session on `/overview` is the same gate: the dashboard must not
  // stand in for the sign-in screen once the session is gone.
  const expiredAppHome = () => sessionExpired() && path() === "/overview";
  const gated = () =>
    !signedIn() && (requiresSession(path()) || expiredAppHome());

  createEffect(
    () => ({
      current: path(),
      gated: gated(),
      signedIn: signedIn(),
      expired: sessionExpired(),
    }),
    (value) => {
      if (typeof window === "undefined") return;

      const needsSession =
        requiresSession(value.current) || value.current === "/overview";

      if (
        value.expired &&
        !isSignInPath(value.current) &&
        needsSession
      ) {
        // Keep the page they were on, so signing back in returns there, and
        // carry the notice the sign-in screen already renders for `relogin`.
        // A public page (the landing, the sample, a policy) is readable
        // without a session, so it simply re-renders signed out.
        navigate(
          expiredSignInPath(window.location.pathname, window.location.search),
          { replace: true },
        );

        return;
      }

      if (isSignInPath(value.current)) {
        clearSessionExpired();
      }

      if (value.gated) {
        navigate(signInPath(value.current), { replace: true });

        return;
      }

      if (value.signedIn && isSignInPath(value.current)) {
        navigate("/overview", { replace: true });
      }
    },
  );

  // PostHog records the document load as its own `$pageview`; a single-page
  // app has to record every later route itself. The first run here is that
  // document load, so it is skipped to avoid counting it twice.
  let firstPageView = true;

  createEffect(
    () => path(),
    (current) => {
      if (firstPageView) {
        firstPageView = false;

        return;
      }

      if (isDevPath(current)) return;

      capture("page_view", { page: pageNameFor(current), path: current });
    },
  );

  // The profile page publishes its own title, description and versioned card
  // from the server-resolved view, so the site-wide tags would be a duplicate.
  const profilePage = () => matchedRoute(path()) === "/@:username";

  // Every page owns its copy in `lib/seo`; this only decides whether it may be
  // indexed. The landing is public content even for a signed-in reader, and
  // every app page marks itself noindex.
  const seo = () => pageSeoFor(path());
  const indexable = () => seo().indexable && !profilePage();

  return (
    <Show when={!devPage()} fallback={props.children}>
      <Show when={!profilePage()}>
        <Seo
          title={seo().title}
          description={seo().description}
          path={seo().path}
          breadcrumbs={seo().breadcrumbs}
          publicPage={indexable()}
        />
      </Show>

      <Show
        when={bare()}
        fallback={
          <Show
            when={gated()}
            fallback={
              <Show
                when={landing()}
                fallback={
                  <Show
                    when={signedIn() && !publicOnly()}
                    fallback={
                      <PublicLayout>
                        <Errored
                          fallback={(error, reset) => (
                            <AppError error={error()} reset={reset} />
                          )}
                        >
                          <Loading fallback={<PageSkeleton />}>
                            <Routed>{props.children}</Routed>
                          </Loading>
                        </Errored>
                      </PublicLayout>
                    }
                  >
                    <AppShell>
                      <Errored
                        fallback={(error, reset) => (
                          <AppError error={error()} reset={reset} />
                        )}
                      >
                        <Loading fallback={<PageSkeleton />}>
                          <Routed>{props.children}</Routed>
                        </Loading>
                      </Errored>
                    </AppShell>
                  </Show>
                }
              >
                {/* The landing page owns its chrome: the wordmark and the
                    account slot, with no section links. It stays the landing
                    for a signed-in visitor too, so the account menu is the
                    only app affordance it needs. */}
                <Errored
                  fallback={(error, reset) => (
                    <AppError error={error()} reset={reset} />
                  )}
                >
                  <Loading fallback={<PageSkeleton />}>
                    <Routed>{props.children}</Routed>
                  </Loading>
                </Errored>
              </Show>
            }
          >
            {/* Redirecting; the sign-in screen is the honest thing to show. */}
            <PublicLayout>
              <SignInPage />
            </PublicLayout>
          </Show>
        }
      >
        <Errored
          fallback={(error, reset) => <AppError error={error()} reset={reset} />}
        >
          <Loading fallback={<PageSkeleton />}>
            <Routed>{props.children}</Routed>
          </Loading>
        </Errored>
      </Show>

      <RoutePending />
      <RouteTransitions />
      <FirstSyncWatcher />
      <Show when={!bare()}>
        <PageEntrance />
      </Show>
    </Show>
  );
}
