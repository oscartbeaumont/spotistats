import { createRouter } from "@solidjs/router";
import { lazy } from "solid-js";
import type { Component } from "solid-js";

import { appPaths, devPaths, type AppPath } from "./lib/routes";
import LoginPage from "./pages/Login";

/**
 * Routes are loaded on demand. Only the route for the current URL enters the
 * server render and the first client chunk, so heavy pages (export, analytics)
 * stay out of the initial graph. The login page is eager because the layout
 * renders it for every signed-out request.
 */

const ProfilePage = lazy(() => import("./pages/Profile"));

const StoryPage = lazy(() => import("./pages/Story"));

const FavouritesTracks = lazy(() =>
  import("./pages/Favourites").then((module) => ({
    default: () => <module.FavouritesPage kind="tracks" />,
  })),
);

const FavouritesAlbums = lazy(() =>
  import("./pages/Favourites").then((module) => ({
    default: () => <module.FavouritesPage kind="albums" />,
  })),
);

const ExportPage = lazy(() => import("./pages/Export"));

const DiscoverPage = lazy(() => import("./pages/Discover"));

const AccountPage = lazy(() => import("./pages/Account"));

const PrivacyPage = lazy(() => import("./pages/Privacy"));

const SecurityPage = lazy(() => import("./pages/Security"));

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

/** Every app path must name a page, and every page must be reachable. */
const pages: Record<AppPath, Component> = {
  "/": ProfilePage,
  "/story": StoryPage,
  "/favourites/tracks": FavouritesTracks,
  "/favourites/albums": FavouritesAlbums,
  "/export": ExportPage,
  "/discover": DiscoverPage,
  "/account": AccountPage,
  "/privacy": PrivacyPage,
  "/security": SecurityPage,
  "/login": LoginPage,
};

export const Router = createRouter({
  routes: [
    ...appPaths.map((path) => ({ path, component: pages[path] })),
    ...devRoutes,
    { path: "*404", component: NotFoundPage },
  ],
});
