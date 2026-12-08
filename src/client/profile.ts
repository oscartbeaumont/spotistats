import { createSignal } from "solid-js";

import type { ProfileView } from "~/api";
import { api } from "./api";

/**
 * The signed-in account's profile, for the shell's avatar menu and the
 * Overview's Share button.
 *
 * The username and privacy flag are not part of the session response (they
 * belong to the profile settings), and the shell and page should not each
 * fetch them: one cached read serves the desktop menu, the phone menu and both
 * responsive copies of the Share button. A failed read simply hides the
 * username and the share action.
 */
const [profileUsername, setProfileUsername] = createSignal<string | null>(null);
const [publicProfileUsername, setPublicProfileUsername] =
  createSignal<string | null>(null);

export { profileUsername, publicProfileUsername };

/** Settings updates the cached name after a claim, so the menu follows. */
export function rememberProfileUsername(name: string | null): void {
  setProfileUsername(name);
  // The privacy flag comes from the same read as the name, so a claim or a
  // privacy change can make that read stale. The next page that needs the
  // public state reads it again.
  setPublicProfileUsername(null);
  loading = null;
}

let loading: Promise<ProfileView | null> | null = null;

function loadProfile(): Promise<ProfileView | null> {
  if (loading !== null) return loading;

  loading = api.profile().then(
    (profile) => {
      setProfileUsername(profile.username);
      setPublicProfileUsername(
        profile.isPublic && profile.username !== null ? profile.username : null,
      );

      return profile;
    },
    () => {
      // The menu and the share button still work without it; Settings is the
      // destination either way.
      setProfileUsername(null);
      setPublicProfileUsername(null);

      return null;
    },
  );

  return loading;
}

export function loadProfileUsername(): Promise<void> {
  return loadProfile().then(() => undefined);
}

/**
 * The username of a public profile, or null when there is no page to share.
 * Sharing the same in-flight read as `loadProfileUsername` keeps two copies of
 * the Share button from issuing two `GET /api/profile` calls.
 */
export function loadPublicProfileUsername(): Promise<string | null> {
  return loadProfile().then(() => publicProfileUsername());
}
