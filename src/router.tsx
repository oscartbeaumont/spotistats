import { createRouter } from "@solidjs/router";
import { lazy } from "solid-js";
import type { Component } from "solid-js";

import { appPaths, devPaths, type AppPath } from "./lib/routes";
import HomePage from "./pages/Home";
import PrivacyPage from "./pages/Privacy";
import SecurityPage from "./pages/Security";
import SignInPage from "./pages/SignIn";

/**
 * Routes are loaded on demand. Only the route for the current URL enters the
 * server render and the first client chunk, so heavy pages stay out of the
 * initial graph. The landing page and sign-in are eager because every
 * signed-out request lands on one of them; the signed-in overview is lazy.
 */

const OverviewPage = lazy(() => import("./pages/Overview"));

const TopPage = lazy(() => import("./pages/Top"));

const LibraryPage = lazy(() => import("./pages/Library"));

const TransferNewPage = lazy(() => import("./pages/TransferNew"));

const JobPage = lazy(() => import("./pages/Job"));

const SettingsPage = lazy(() => import("./pages/Settings"));

const MergeAccountsPage = lazy(() => import("./pages/MergeAccounts"));

const RewindPage = lazy(() => import("./pages/Rewind"));

const TermsPage = lazy(() => import("./pages/Terms"));

const PublicProfilePage = lazy(() => import("./pages/PublicProfile"));

const NotFoundPage = lazy(() => import("./pages/NotFound"));

/**
 * The design system gallery. The import only exists in a development build:
 * the DEV flag folds to false in production, so the chunk is never emitted and
 * the route is never matched.
 */
const devRoutes = import.meta.env.DEV
  ? devPaths.map((path) => ({
      path,
      component: lazy(() => import("./pages/Ui")),
    }))
  : [];

/** Every static app path must name a page, and every page must be reachable. */
const pages: Record<AppPath, Component> = {
  "/": HomePage,
  "/overview": OverviewPage,
  "/signin": SignInPage,
  "/top/tracks": TopPage,
  "/top/artists": TopPage,
  "/top/albums": TopPage,
  "/library": LibraryPage,
  "/library/transfer": TransferNewPage,
  "/settings": SettingsPage,
  "/settings/profile": SettingsPage,
  "/settings/connections": SettingsPage,
  "/settings/connections/merge": MergeAccountsPage,
  "/settings/data": SettingsPage,
  "/rewind": RewindPage,
  "/terms": TermsPage,
  "/privacy": PrivacyPage,
  "/security": SecurityPage,
};

export const Router = createRouter({
  routes: [
    ...appPaths.map((path) => ({ path, component: pages[path] })),
    { path: "/library/jobs/:id", component: JobPage },
    // Solid Router only treats a whole segment as a parameter, so `/@:name`
    // would be a literal path. The page reads the `@` prefix itself and
    // answers any other single segment with the 404 page. Static routes score
    // higher than this one, so `/signin` and `/terms` never reach it.
    { path: "/:handle", component: PublicProfilePage },
    ...devRoutes,
    { path: "*404", component: NotFoundPage },
  ],
});
