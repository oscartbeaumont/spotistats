import { Show } from "solid-js";

import { useSession } from "~/client/session";

import LandingPage from "./Landing";
import OverviewPage from "./Overview";

/**
 * `/` is two pages: the landing page for a visitor without a session and the
 * overview for one with it. The server already knows which, so this renders
 * the right one in the HTML rather than swapping after hydration.
 */
export default function HomePage() {
  const session = useSession();

  return (
    <Show when={session.signedIn()} fallback={<LandingPage />}>
      <OverviewPage />
    </Show>
  );
}
