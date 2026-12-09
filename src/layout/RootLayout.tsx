import { useLocation, useNavigate } from "@solidjs/router";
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
 * Navigation with a View Transition (DESIGN.md → Motion).
 *
 * The router does not expose a transition hook, so a plain left-click on a
 * same-origin link is taken over: the update runs inside
 * `document.startViewTransition`, and the chrome stays put because only the
 * page wrapper is named. Modified clicks, downloads, new tabs, external links
 * and same-page hash changes keep their normal behaviour; reduced motion
 * returns before a transition starts.
 *
 * A tab inside the current section is left to the router: its content updates
 * in place, and snapshotting the page would only animate a stale frame.
 */
function interceptNavigation(
  event: MouseEvent,
  navigate: ReturnType<typeof useNavigate>,
): void {
  if (event.defaultPrevented) return;
  if (event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const target = event.target;

  if (!(target instanceof Element)) return;

  const anchor = target.closest("a");

  if (!(anchor instanceof HTMLAnchorElement)) return;
  if (anchor.target !== "" && anchor.target !== "_self") return;
  if (anchor.hasAttribute("download")) return;

  const rel = anchor.getAttribute("rel")?.split(/\s+/) ?? [];

  if (rel.includes("external")) return;

  const href = anchor.getAttribute("href");

  if (href === null || href === "") return;
  if (href.startsWith("#")) return;

  const url = new URL(href, window.location.href);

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

  void runViewTransition(
    async () => {
      navigate(`${url.pathname}${url.search}${url.hash}`);
      // Yield one macrotask so Solid's navigation transition commits the new
      // match (and writes the DOM) before the browser snapshots the incoming
      // page. Frame callbacks are frozen while this update runs, and awaiting
      // the router's own routing state would deadlock: it stays busy until
      // this transition resolves.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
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

/** Mounts the click listener that turns link navigation into a transition. */
function RouteTransitions() {
  const navigate = useNavigate();

  onSettled(() => {
    // Capture phase: the router installs its own document listener when it
    // mounts, and it would otherwise handle the click (and mark it
    // `defaultPrevented`) before this one sees it.
    document.addEventListener(
      "click",
      (event) => interceptNavigation(event, navigate),
      { capture: true },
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
                            {props.children}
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
                        <Loading fallback={<PageSkeleton />}>{props.children}</Loading>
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
                  <Loading fallback={<PageSkeleton />}>{props.children}</Loading>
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
          <Loading fallback={<PageSkeleton />}>{props.children}</Loading>
        </Errored>
      </Show>

      <RouteTransitions />
      <Show when={!bare()}>
        <PageEntrance />
      </Show>
    </Show>
  );
}
