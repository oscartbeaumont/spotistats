import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { Button } from "~/ui/Button";

import { HistoryRow } from "./HistoryRow";

/**
 * The quiet half of the Library: getting plays in and out.
 *
 * Import is an entry row, not an open panel: the formats, file pickers and
 * column mapping live in the import dialog, which only mounts once asked for.
 * The rows for Last.fm and export are passed in so the page decides which of
 * them apply.
 */
export function HistoryCard(props: {
  importsOn: boolean;
  importRunning: boolean;
  onImport: () => void;
  children?: JSX.Element;
}) {
  return (
    <section class="min-w-0 rounded-tile bg-surface p-pad">
      <h2 class="text-card-title font-semibold text-ink">Listening history</h2>
      <ul class="mt-4">
        <Show when={props.importsOn}>
          <HistoryRow
            title="Import history"
            badge={
              <Show when={props.importRunning}>
                <span class="inline-flex items-center rounded-pill border border-cobalt/40 px-2.5 py-0.5 text-small font-medium text-cobalt">
                  Importing
                </span>
              </Show>
            }
            description="Spotify, Apple Music, YouTube or any CSV export."
            action={
              <Button variant="secondary" onClick={props.onImport}>
                {props.importRunning ? "View import" : "Import a file"}
              </Button>
            }
          />
        </Show>
        {props.children}
      </ul>
    </section>
  );
}
