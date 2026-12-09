import { useNavigate } from "@solidjs/router";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ui-sdk/solid/menu";
import { Predicate } from "effect";
import { onSettled, Show } from "solid-js";

import { api, apiFailureMessage } from "~/client/api";
import { captureError, resetAnalytics } from "~/client/analytics";
import { loadProfileUsername, profileUsername } from "~/client/profile";
import { useSession } from "~/client/session";
import { Avatar } from "~/ui/Avatar";
import { toast } from "~/ui/Toast";

/**
 * The account avatar and its menu: Settings, the public profile when the
 * account has a username, and Sign out.
 *
 * The app shell and the landing page both show the same control, so a visitor
 * who is signed in sees one account menu wherever they are. It reads the
 * session from the server snapshot rather than asking the API, which is what
 * lets the landing page render the right state before hydration.
 */
export function AccountMenu(props: { class?: string }) {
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
            class={`grid size-11 shrink-0 place-items-center rounded-pill border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt ${props.class ?? ""}`}
          >
            <Avatar
              name={value().displayName}
              src={value().avatarUrl}
              size="sm"
            />
          </MenuTrigger>
          <MenuContent class="min-w-44 rounded-tile border border-line bg-surface p-1 font-sans text-small shadow-[0_18px_40px_rgb(18_18_18_/_0.16)]">
            <p class="truncate px-2.5 pb-1.5 pt-1.5 font-semibold text-ink">
              {value().displayName}
            </p>
            <MenuSeparator class="mb-1 h-px bg-line" />
            <MenuItem
              value="overview"
              class="flex min-h-10 cursor-pointer items-center rounded-control px-2.5 py-1.5 no-underline outline-none data-highlighted:bg-prev"
              render={(item) => (
                <a {...item} href="/overview">
                  Overview
                </a>
              )}
            >
              Overview
            </MenuItem>
            <MenuItem
              value="settings"
              class="flex min-h-10 cursor-pointer items-center rounded-control px-2.5 py-1.5 no-underline outline-none data-highlighted:bg-prev"
              render={(item) => (
                <a {...item} href="/settings">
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
                  class="flex min-h-10 cursor-pointer items-center rounded-control px-2.5 py-1.5 no-underline outline-none data-highlighted:bg-prev"
                  render={(item) => (
                    <a {...item} href={`/@${name()}`}>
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
              class="flex min-h-10 cursor-pointer items-center rounded-control px-2.5 py-1.5 text-down outline-none data-highlighted:bg-down-bg"
            >
              Sign out
            </MenuItem>
          </MenuContent>
        </Menu>
      )}
    </Show>
  );
}
