import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import type { PhaseState } from "~/lib/transfer";

import { CheckIcon } from "./icons";

/**
 * The step rail the wizard and the job page share.
 *
 * It is a list of labels with a numbered circle each, joined by a hairline.
 * The current step is cobalt, a finished one is ink with a tick, and a step
 * that has not started is a quiet outlined circle. Nothing here animates: the
 * page transition already moves the eye.
 */

export type StepState = "done" | "current" | "upcoming" | "stopped";

export interface Step {
  readonly label: string;
  readonly state: StepState;
}

const circles: Record<StepState, string> = {
  done: "border-ink bg-ink text-white",
  current: "border-cobalt bg-cobalt text-white",
  upcoming: "border-line bg-surface text-mute",
  stopped: "border-down bg-down text-white",
};

const labels: Record<StepState, string> = {
  done: "text-ink",
  current: "font-medium text-ink",
  upcoming: "text-mute",
  stopped: "text-down",
};

export function Stepper(props: {
  steps: readonly Step[];
  /** Called for a finished step; omit to keep the rail read-only. */
  onSelect?: (index: number) => void;
  /** Names the rail for a screen reader. */
  label: string;
  class?: string;
}) {
  return (
    <ol
      aria-label={props.label}
      class={`flex w-full items-center ${props.class ?? ""}`}
    >
      <For each={props.steps}>
        {(step, index) => (
          <li class="flex min-w-0 flex-1 items-center gap-2.5 last:flex-none">
            <Show
              when={props.onSelect !== undefined && step.state === "done"}
              fallback={
                <>
                  <span
                    aria-hidden="true"
                    class={`grid size-6 shrink-0 place-items-center rounded-pill border text-[0.75rem] font-medium ${circles[step.state]}`}
                  >
                    <Show when={step.state === "done"} fallback={index() + 1}>
                      <CheckIcon class="size-3.5" />
                    </Show>
                  </span>
                  <span class={`truncate text-small ${labels[step.state]}`}>
                    {step.label}
                    <span class="sr-only">, step {index() + 1} of {props.steps.length}</span>
                  </span>
                </>
              }
            >
              <button
                type="button"
                onClick={() => props.onSelect?.(index())}
                class="flex min-w-0 items-center gap-2.5 rounded-control text-left transition-colors duration-[var(--dur-hover)] hover:text-cobalt"
              >
                <span
                  aria-hidden="true"
                  class={`grid size-6 shrink-0 place-items-center rounded-pill border ${circles[step.state]}`}
                >
                  <CheckIcon class="size-3.5" />
                </span>
                <span class={`truncate text-small ${labels[step.state]}`}>
                  {step.label}
                </span>
              </button>
            </Show>
            <Show when={index() < props.steps.length - 1}>
              <span class="mx-3 h-px min-w-4 flex-1 bg-line" aria-hidden="true" />
            </Show>
          </li>
        )}
      </For>
    </ol>
  );
}

/**
 * The phone's version: five segments, with the current one cobalt, finished
 * ones ink, and the rest the page's hairline colour.
 */
export function StepSegments(props: {
  steps: readonly Step[];
  /**
   * The left-hand label, like "Step 2 of 5" or "Matching · 62%". It takes JSX
   * so the phase name can cross-fade on its own while the percentage ticks.
   */
  caption: JSX.Element;
  /** The right-hand label: the step's own name, when there is room for one. */
  aside?: string;
  class?: string;
}) {
  const total = () => props.steps.length;

  return (
    <div class={props.class}>
      <div class="flex gap-1" aria-hidden="true">
        <For each={props.steps}>
          {(step) => (
            <span
              class={`h-[3px] flex-1 rounded-pill ${
                step.state === "done"
                  ? "bg-ink"
                  : step.state === "current"
                    ? "bg-cobalt"
                    : step.state === "stopped"
                      ? "bg-down"
                      : "bg-prev"
              }`}
            />
          )}
        </For>
      </div>
      <div class="mt-2 flex items-baseline justify-between gap-3">
        <p class="font-mono text-mono-data uppercase tracking-[0.08em] text-mute">
          {props.caption}
        </p>
        <Show when={props.aside}>
          {(aside) => <p class="text-small text-mute">{aside()}</p>}
        </Show>
        <p class="sr-only">
          Step {props.steps.findIndex((step) => step.state === "current") + 1} of {total()}
        </p>
      </div>
    </div>
  );
}

const phaseTone = (state: PhaseState): string =>
  state === "active"
    ? "text-ink font-medium"
    : state === "stopped"
      ? "text-down"
      : state === "pending"
        ? "text-mute"
        : "text-ink";

/**
 * The rail's phase list: each phase's name on the left and what it is doing on
 * the right, so the running job can be read at a glance beside the live list.
 */
export function PhaseList(props: {
  phases: readonly {
    name: string;
    state: PhaseState;
    detail: string | null;
  }[];
}) {
  return (
    <ol class="space-y-1.5">
      <For each={props.phases}>
        {(phase) => (
          <li class="flex items-baseline justify-between gap-4">
            <span class={`text-small ${phaseTone(phase.state)}`}>
              <Show when={phase.state === "done"}>
                <CheckIcon class="mr-1.5 inline size-3.5 align-[-2px] text-ink" />
              </Show>
              {phase.name}
            </span>
            <span class="text-right text-small text-mute">
              {phase.detail ?? "Not started"}
            </span>
          </li>
        )}
      </For>
    </ol>
  );
}
