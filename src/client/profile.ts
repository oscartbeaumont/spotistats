import { createSignal } from "solid-js";

import { api } from "./api";

/**
 * The signed-in account's public username, for the shell's avatar menu.
 *
 * The username is not part of the session response (it belongs to the profile
 * settings), and the shell should not fetch it once per menu: both the desktop
 * and the phone menu read this one cache, and a failed read simply hides the
 * "Your profile" item.
 */
const [profileUsername, setProfileUsername] = createSignal<string | null>(null);

export { profileUsername };

/** Settings updates the cached name after a claim, so the menu follows. */
export function rememberProfileUsername(name: string | null): void {
  setProfileUsername(name);
}

let loading: Promise<void> | null = null;

export function loadProfileUsername(): Promise<void> {
  if (loading !== null) return loading;

  loading = api.profile().then(
    (profile) => {
      setProfileUsername(profile.username);
    },
    () => {
      // The menu still works without it; Settings is the destination either
      // way.
      setProfileUsername(null);
    },
  );

  return loading;
}
