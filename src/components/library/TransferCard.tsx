import { Show } from "solid-js";

import type { ServiceId } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { lastTransfer, relativeTime } from "~/lib/library";
import { buttonStyles } from "~/ui/Button";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";

const Arrow = () => (
  <svg
    class="size-4 shrink-0 text-mute"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M5 12h14" />
    <path d="m13 6 6 6-6 6" />
  </svg>
);

function ServiceChip(props: { from: ServiceId | "archive"; label?: string }) {
  return (
    <span class="inline-flex items-center gap-2 rounded-pill border border-line bg-paper py-1 pe-3 ps-1.5 text-small text-ink">
      <Show
        when={props.from === "archive" ? null : props.from}
        fallback={
          <span class="inline-flex size-6 items-center justify-center rounded-pill bg-prev text-ink">
            <svg
              class="size-3"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
              <path d="M14 3v5h5" />
            </svg>
          </span>
        }
      >
        {(service) => <ServiceIcon service={service()} size="sm" />}
      </Show>
      {props.label ?? (props.from === "archive" ? "Archive" : serviceLabel(props.from))}
    </span>
  );
}

/**
 * The transfer entry point.
 *
 * The chips show the last run when there is one, because "Spotify → YouTube
 * Music, three days ago" is the most useful thing this card can say. With no
 * run yet they stay as an empty outline rather than inventing a pair.
 */
export function TransferCard(props: { jobs: () => readonly JobRecord[] }) {
  const summary = () => lastTransfer(props.jobs());

  return (
    <section class="flex min-w-0 flex-col rounded-tile bg-surface p-pad">
      <h2 class="text-card-title font-semibold text-ink">Transfer</h2>
      <p class="mt-2 flex-1 text-body text-mute">
        Move playlists, liked songs and saved albums between the services you
        have connected.
      </p>

      <div class="mt-4 flex flex-wrap items-center gap-2">
        <Show
          when={summary()}
          fallback={
            <>
              <span class="inline-flex items-center rounded-pill border border-dashed border-line px-3 py-1.5 text-small text-mute">
                Pick a source
              </span>
              <Arrow />
              <span class="inline-flex items-center rounded-pill border border-dashed border-line px-3 py-1.5 text-small text-mute">
                Pick a target
              </span>
            </>
          }
        >
          {(last) => (
            <>
              <ServiceChip from={last().from} />
              <Arrow />
              <ServiceChip from={last().to} />
            </>
          )}
        </Show>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-3">
        <a href="/library/transfer" class={buttonStyles("primary")}>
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
            <path d="M5 12h14" />
            <path d="m13 6 6 6-6 6" />
          </svg>
          Choose what to move
        </a>
        <Show when={summary()}>
          {(last) => (
            <span class="text-small text-mute">
              Last transfer {relativeTime(last().at, Date.now())}
            </span>
          )}
        </Show>
      </div>
    </section>
  );
}