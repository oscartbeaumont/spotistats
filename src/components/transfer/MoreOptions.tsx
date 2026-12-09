import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "@ui-sdk/solid/drawer";
import { Input } from "@ui-sdk/solid/input";
import { For, Show, createSignal } from "solid-js";

import type { ServiceId } from "~/api";
import { apiFailureMessage } from "~/client/api";
import { transferApi } from "~/client/transfer";
import { confidencePercent, type ReviewRow } from "~/lib/transfer";
import type { TrackRef } from "~/server/services/model";
import { Button } from "~/ui/Button";
import { serviceLabel } from "~/ui/services";

import { QuestionIcon, SearchIcon } from "./icons";
import { ConfidenceChip, TrackLine } from "./TrackLine";

/**
 * The "More options" sheet: the other candidates, a manual catalog search and
 * Skip.
 *
 * It is a drawer rather than a dialog because the phone reference opens it as
 * a bottom sheet; on desktop the same sheet keeps the page behind it visible,
 * which is what the review screen needs while comparing rows.
 */
export function MoreOptions(props: {
  row: ReviewRow;
  target: ServiceId | null;
  onChoose: (track: TrackRef) => void;
  onSkip: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [results, setResults] = createSignal<readonly TrackRef[] | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const search = async () => {
    const target = props.target;
    const text = query().trim();

    if (target === null || text === "") return;

    setBusy(true);
    setError(null);

    try {
      const answer = await transferApi.catalogSearch(target, text);

      setResults(answer.tracks);
    } catch (cause) {
      setResults([]);
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const choose = (track: TrackRef) => {
    props.onChoose(track);
    setOpen(false);
  };

  return (
    <Drawer open={open()} onOpenChange={setOpen}>
      <DrawerTrigger
        aria-label={`More options for ${props.row.source?.title ?? "this track"}`}
        class="grid size-9 shrink-0 place-items-center rounded-control border border-line bg-surface text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
      >
        <QuestionIcon class="size-4" />
      </DrawerTrigger>
      <DrawerBackdrop />
      <DrawerContent class="max-h-[85dvh] overflow-y-auto">
        <div class="mx-auto mb-4 h-1 w-9 rounded-pill bg-line" aria-hidden="true" />
        <div class="flex items-start justify-between gap-4">
          <div class="min-w-0">
            <DrawerTitle>Other options</DrawerTitle>
            <DrawerDescription class="mt-1">
              Pick another match, search {props.target === null ? "the catalog" : serviceLabel(props.target)},
              or skip this track.
            </DrawerDescription>
          </div>
          <DrawerClose
            aria-label="Close"
            class="-mr-2 -mt-2 inline-flex size-10 shrink-0 items-center justify-center rounded-control border-0 bg-transparent p-0 text-mute hover:bg-prev hover:text-ink"
          >
            <svg
              class="size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </DrawerClose>
        </div>

        <div class="mt-4 rounded-control bg-prev/60 p-3">
          <TrackLine track={props.row.source} />
        </div>

        <Show when={props.row.candidates.length > 0}>
          <h3 class="mt-5 text-small font-semibold uppercase tracking-[0.08em] text-mute">
            Suggestions
          </h3>
          <ul class="mt-2 divide-y divide-line">
            <For each={props.row.candidates}>
              {(candidate) => (
                <li class="flex items-center gap-3 py-2">
                  <TrackLine track={candidate} class="min-w-0 flex-1" />
                  <Show when={props.row.source}>
                    {(source) => (
                      <ConfidenceChip percent={confidencePercent(source(), candidate)} />
                    )}
                  </Show>
                  <Button size="sm" variant="secondary" onClick={() => choose(candidate)}>
                    Use
                  </Button>
                </li>
              )}
            </For>
          </ul>
        </Show>

        <h3 class="mt-5 text-small font-semibold uppercase tracking-[0.08em] text-mute">
          Search the catalog
        </h3>
        <form
          class="mt-2 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div class="relative min-w-0 flex-1">
            <SearchIcon class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mute" />
            <Input
              type="search"
              value={query()}
              onValueChange={(value) => setQuery(value ?? "")}
              aria-label="Search the catalog"
              placeholder="Track or artist"
              class="w-full pl-10"
            />
          </div>
          <Button type="submit" variant="secondary" loading={busy()} disabled={query().trim() === ""}>
            Search
          </Button>
        </form>

        <Show when={error()}>
          {(message) => (
            <p class="mt-2 text-small text-down" role="alert">
              {message()}
            </p>
          )}
        </Show>

        <Show when={results()}>
          {(tracks) => (
            <Show
              when={tracks().length > 0}
              fallback={
                <p class="mt-3 text-small text-mute">
                  Nothing found. Try fewer words, or the artist on its own.
                </p>
              }
            >
              <ul class="mt-2 divide-y divide-line">
                <For each={tracks()}>
                  {(track) => (
                    <li class="flex items-center gap-3 py-2">
                      <TrackLine track={track} class="min-w-0 flex-1" />
                      <Button size="sm" variant="secondary" onClick={() => choose(track)}>
                        Use
                      </Button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>

        <div class="mt-5 border-t border-line pt-4">
          <Button
            variant="ghost"
            onClick={() => {
              props.onSkip();
              setOpen(false);
            }}
            class="w-full"
          >
            Skip this track
          </Button>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
