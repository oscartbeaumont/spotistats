import { Show } from "solid-js";

import type { Config, SessionIdentity } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { Button } from "~/ui/Button";

import { RestoreAction } from "./RestoreAction";

const DownloadIcon = () => (
  <svg
    class="size-4"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 4v12" />
    <path d="m7 11 5 5 5-5" />
    <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
  </svg>
);

/**
 * Backing up and restoring, the second of the Library's main jobs.
 *
 * Both halves are one idea (a copy you own, and the way back), so they share a
 * tile: backup is the button, restore the quieter action under it. Restore
 * writes through the transfer workflow, so it only appears with transfers on.
 */
export function KeepCopyCard(props: {
  identities: readonly SessionIdentity[];
  config: Config | null;
  canBackup: boolean;
  restoreOn: boolean;
  onBackup: () => void;
  onStarted: (job: JobRecord) => void;
}) {
  return (
    <section class="flex h-full min-w-0 flex-col rounded-tile bg-surface p-pad">
      <h2 class="text-[1.375rem] font-bold leading-tight tracking-[-0.02em] text-ink">
        Keep a copy
      </h2>
      <p class="mt-2 text-body text-mute">
        Save your playlists, saved music and history as a file you can restore
        to any service later.
      </p>

      <div class="mt-auto grid gap-2 pt-6">
        <Show
          when={props.canBackup}
          fallback={
            <p class="text-small text-mute">
              Connect a service to back it up.
            </p>
          }
        >
          <Button variant="secondary" class="w-full" onClick={props.onBackup}>
            <DownloadIcon />
            Back up a service
          </Button>
        </Show>

        <Show when={props.restoreOn ? props.config : null}>
          {(config) => (
            <RestoreAction
              identities={props.identities}
              config={config()}
              onStarted={props.onStarted}
            />
          )}
        </Show>
      </div>
    </section>
  );
}
