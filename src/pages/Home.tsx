import LandingPage from "./Landing";

/**
 * `/` is always the landing page, signed in or out.
 *
 * The signed-in dashboard lives at `/overview`, so the site root stays a
 * product page for everyone and the landing nav can show the account menu
 * instead of swapping to the app shell. The server session snapshot still
 * decides that nav, so the first paint is already right.
 */
export default function HomePage() {
  return <LandingPage />;
}
