import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import { Progress, ProgressIndicator, ProgressTrack } from "@ui-sdk/solid/progress";
import { For, Show } from "solid-js";

import type { WeeklySummary } from "~/api";
import { formatDayShort } from "~/lib/insights";
import { formatWeekRange, shiftWeek } from "~/lib/weeks";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

export function WeekNavigator(props: {
  selectedWeek: () => string;
  currentWeek: string;
  earliestWeek: string;
  navigating: boolean;
  partial?: boolean;
  onSelect: (week: string) => void;
}) {
  const previousWeek = () => shiftWeek(props.selectedWeek(), -1);
  const nextWeek = () => shiftWeek(props.selectedWeek(), 1);
  const atEarliest = () => props.selectedWeek() <= props.earliestWeek;
  const atCurrent = () => props.selectedWeek() >= props.currentWeek;

  return (
    <section aria-labelledby="week-picker-heading" class="card card-warn md:p-6">
      <div class="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2
            id="week-picker-heading"
            class="text-xl font-black uppercase tracking-tight"
          >
            Choose a week
          </h2>
          <p class="mt-1 text-xs leading-6">
            Monday through Sunday, in your local timezone.
          </p>
        </div>
        <Field class="w-48">
          <FieldLabel class="eyebrow text-[var(--warn-ink)]">
            Jump to week of
          </FieldLabel>
          <Input
            type="date"
            value={props.selectedWeek()}
            min={props.earliestWeek}
            max={props.currentWeek}
            disabled={props.navigating}
            onValueChange={(value) => {
              const week = shiftWeek(value, 0);

              if (week !== null) props.onSelect(week);
            }}
          />
        </Field>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          class="btn-sm"
          disabled={props.navigating || atEarliest()}
          onClick={() => {
            const week = previousWeek();

            if (week !== null) props.onSelect(week);
          }}
        >
          ← Previous week
        </Button>
        <Button
          class="btn-sm"
          disabled={props.navigating || atCurrent()}
          onClick={() => {
            const week = nextWeek();

            if (week !== null) props.onSelect(week);
          }}
        >
          Next week →
        </Button>
        <Button
          variant="primary"
          class="btn-sm"
          disabled={props.navigating || atCurrent()}
          onClick={() => props.onSelect(props.currentWeek)}
        >
          This week
        </Button>
        <span
          aria-live="polite"
          aria-atomic="true"
          class="ml-auto text-sm font-black uppercase tracking-tight"
        >
          {props.navigating ? "Loading_" : formatWeekRange(props.selectedWeek())}
        </span>
        <Show when={props.partial !== undefined}>
          <span class="card-sm px-2 py-1 text-[0.6rem] font-black uppercase tracking-widest">
            {props.partial ? "Week in progress" : "Complete week"}
          </span>
        </Show>
      </div>
    </section>
  );
}

export function WeekHistory(props: {
  weeks: ReadonlyArray<WeeklySummary>;
  selectedWeek: () => string;
  page: number;
  busy: boolean;
  hasMore: boolean;
  error: string | null;
  onSelect: (week: string) => void;
  onPageChange: (page: number) => void;
  onRetry: () => void;
}) {
  const maxListens = () =>
    Math.max(1, ...props.weeks.map((week) => week.listens));

  return (
    <section aria-labelledby="week-history-heading" class="space-y-4">
      <div class="flex flex-wrap items-baseline justify-between gap-3">
        <h2
          id="week-history-heading"
          class="text-lg font-black uppercase tracking-tight"
        >
          Weeks with listens
        </h2>
        <p class="prose text-xs">
          Quiet weeks are still available with the controls above.
        </p>
      </div>
      <Show when={props.error}>
        {(message) => (
          <Alert tone="danger">
            <p>{message()}</p>
            <Button variant="ghost" class="btn-sm justify-self-start" onClick={props.onRetry}>
              Retry week list
            </Button>
          </Alert>
        )}
      </Show>
      <Show
        when={props.weeks.length > 0}
        fallback={
          props.busy ? (
            <Progress aria-label="Loading observed weeks">
              <ProgressTrack>
                <ProgressIndicator />
              </ProgressTrack>
            </Progress>
          ) : (
            <Alert tone="info" class="border-dashed">
              {props.error
                ? "The week list is unavailable."
                : props.page > 1
                  ? "No weeks on this page. Try the previous page."
                  : "No listens have been synced yet. Your first week will appear here."}
            </Alert>
          )
        }
      >
        <nav
          aria-label="Observed listening weeks"
          class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6"
        >
          <For each={props.weeks}>
            {(week) => (
              <button
                type="button"
                aria-current={
                  week.weekStart === props.selectedWeek() ? "date" : undefined
                }
                aria-label={`${formatWeekRange(week.weekStart)}, ${week.listens} listens`}
                disabled={props.busy}
                onClick={() => props.onSelect(week.weekStart)}
                class={`card-sm min-w-0 text-left transition hover:bg-[var(--green)] hover:text-[var(--ink)] disabled:opacity-50 ${
                  week.weekStart === props.selectedWeek()
                    ? "bg-[var(--ink)] text-[var(--paper)] hover:bg-[var(--ink)] hover:text-[var(--paper)]"
                    : ""
                }`}
              >
                <span class="block truncate text-xs font-black uppercase tracking-tight">
                  {formatDayShort(week.weekStart)}
                </span>
                <span class="meta mt-1 block text-[0.6rem]">
                  {week.listens.toLocaleString()} plays
                </span>
                <span class="mt-3 flex h-8 items-end bg-[var(--paper-sunk)] p-1">
                  <span
                    class="insight-bar block w-full origin-bottom bg-[var(--green)]"
                    style={`height:${Math.max(8, (week.listens / maxListens()) * 100)}%`}
                  />
                </span>
              </button>
            )}
          </For>
        </nav>
      </Show>
      <div class="flex flex-wrap items-center gap-2">
        <Button
          class="btn-sm"
          disabled={props.busy || props.page <= 1}
          onClick={() => props.onPageChange(props.page - 1)}
        >
          ← Previous page
        </Button>
        <span class="meta">Page {props.page}</span>
        <Button
          class="btn-sm"
          disabled={props.busy || !props.hasMore}
          onClick={() => props.onPageChange(props.page + 1)}
        >
          Next page →
        </Button>
      </div>
    </section>
  );
}
