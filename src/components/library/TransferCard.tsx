import { Show } from "solid-js";

import type { ServiceId } from "~/api";
import type { JobRecord } from "~/api/jobs";
import { lastTransfer, relativeTime } from "~/lib/library";
import { buttonStyles } from "~/ui/Button";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";

const Arrow = () => (
  <svg
    class="size-4 shrink-0 text-white/70"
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

const ArrowIcon = () => (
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
);

function ServiceChip(props: { from: ServiceId | "archive"; label?: string }) {
  return (
    <span class="inline-flex min-w-0 items-center gap-2 rounded-pill bg-surface py-1 pe-3 ps-1.5 text-small text-ink">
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
 * The transfer entry point, and the Library's one primary action.
 *
 * The chips show the last run when there is one, because "Spotify → YouTube
 * Music, three days ago" is the most useful thing this tile can say. With no
 * run yet they stay as an empty outline rather than inventing a pair. With
 * only one service connected the tile says how to get a second one; the
 * wizard still opens, because an archive can be the source.
 */
export function TransferCard(props: {
  jobs: () => readonly JobRecord[];
  /** Distinct services the account can use right now. */
  connectedServices: number;
}) {
  const summary = () => lastTransfer(props.jobs());

  return (
    <section class="flex h-full min-w-0 flex-col rounded-tile bg-cobalt p-pad text-white">
      <h2 class="text-[1.375rem] font-bold leading-tight tracking-[-0.02em]">
        Move your music
      </h2>
      <p class="mt-2 max-w-[48ch] text-body text-white/80">
        Copy playlists, liked songs and saved albums from one service to
        another.
      </p>

      <div class="mt-5 flex flex-wrap items-center gap-2">
        <Show
          when={summary()}
          fallback={
            <>
              <span class="inline-flex items-center rounded-pill border border-dashed border-white/50 px-3 py-1.5 text-small text-white/80">
                From
              </span>
              <Arrow />
              <span class="inline-flex items-center rounded-pill border border-dashed border-white/50 px-3 py-1.5 text-small text-white/80">
                To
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

      <div class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-3 pt-6">
        <a
          href="/library/transfer"
          class={buttonStyles("inverse", "md", "w-full sm:w-auto")}
        >
          <ArrowIcon />
          {summary() === null ? "Start a transfer" : "New transfer"}
        </a>
        <Show
          when={props.connectedServices < 2}
          fallback={
            <Show when={summary()}>
              {(last) => (
                <span class="text-small text-white/80">
                  Last one {relativeTime(last().at, Date.now())}
                </span>
              )}
            </Show>
          }
        >
          <a
            href="/settings/connections"
            class="text-small font-semibold text-white underline-offset-2 hover:underline"
          >
            Connect another service to move between them
          </a>
        </Show>
      </div>
    </section>
  );
}
