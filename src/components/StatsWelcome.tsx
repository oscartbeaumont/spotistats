import { For, Match, Show, Switch } from "solid-js";

import { RefreshFailure } from "~/components/RefreshFailure";
import { scrollBehavior } from "~/lib/motion";
import { welcomeSteps, type WelcomePhase } from "~/lib/statsWelcome";
import { Button, buttonClass } from "~/ui/Button";

/** The accent each step carries once the sync has reached it. */
const stepClass = (state: "done" | "active" | "todo") => {
  switch (state) {
    case "done":
      return "bg-[var(--ink)] text-[var(--green)]";
    case "active":
      return "bg-[var(--paper)]";
    case "todo":
      return "opacity-70";
  }
};

interface WelcomeDetails {
  readonly listenCount: number;
  readonly error: string | null;
}

const welcomeCopy: Record<
  WelcomePhase,
  (details: WelcomeDetails) => { title: string; body: string }
> = {
  connecting: () => ({
    title: "Connecting your account",
    body: "Spotify is connected. Reading what sync has stored so far.",
  }),
  syncing: () => ({
    title: "Importing your last 50 plays",
    body: "Your account is on. Spotify's recent-play window is coming in now, and this page fills in on its own, usually within a few seconds.",
  }),
  ready: ({ listenCount }) => ({
    title: "Your listening history is live",
    body: `${listenCount.toLocaleString()} ${listenCount === 1 ? "play" : "plays"} stored. Below is the history Spotify does not keep: top artists, listening hours, streaks and the shape of your year.`,
  }),
  empty: () => ({
    title: "No recent plays to import",
    body: "Sync ran, but Spotify had no recent plays to hand over. Play something in Spotify, then ask again.",
  }),
  slow: () => ({
    title: "Still waiting on Spotify",
    body: "Spotify has not answered with your recent plays yet. Sync retries on its own, and you can ask again now.",
  }),
  failed: ({ error }) => ({
    title: "The first sync did not land",
    body: `Nothing has been stored yet.${error ? ` Spotify said: ${error}` : ""} Try again, and if it keeps failing, the account page explains why.`,
  }),
  unavailable: () => ({
    title: "Can't reach stats right now",
    body: "The stats sync service did not answer, so there is no account state to read yet. It keeps retrying on its own, and you can ask again now.",
  }),
};

/** Scroll to the insights panel, when it has rendered. */
function scrollToInsights() {
  const target = document.getElementById("insights");

  if (target) {
    target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }
}

function WelcomeActions(props: {
  phase: WelcomePhase;
  insightsReady: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  onRetryStatus: () => void;
}) {
  const waiting = () =>
    props.phase === "empty" ||
    props.phase === "slow" ||
    props.phase === "failed";

  return (
    <div class="mt-5 flex flex-wrap items-center gap-3">
      <Show when={props.phase === "ready"}>
        <Show
          when={props.insightsReady}
          fallback={
            <Button variant="solid" disabled>
              Loading insights_
            </Button>
          }
        >
          <Button variant="solid" onClick={scrollToInsights}>
            See your insights ↓
          </Button>
        </Show>
        <Show when={!props.insightsReady}>
          <span aria-live="polite" class="meta text-[var(--ink)]">
            Insights are still loading
          </span>
        </Show>
      </Show>
      <Show when={waiting()}>
        <Button disabled={props.refreshing} onClick={props.onRefresh}>
          {props.refreshing ? "Refreshing_" : "Refresh now"}
        </Button>
      </Show>
      <Show when={props.phase === "unavailable"}>
        <Button onClick={props.onRetryStatus}>Try again</Button>
      </Show>
      <a href="/account" class={buttonClass("ghost", "btn-sm")}>
        Sync settings
      </a>
    </div>
  );
}

/**
 * The screen a newly connected stats account lands on.
 *
 * Sync is asynchronous, so the first listens arrive after the OAuth callback
 * returns. This panel narrates that wait and hands over to the insights as soon
 * as there is something real to show.
 */
export function StatsWelcome(props: {
  phase: WelcomePhase;
  listenCount: number;
  error: string | null;
  insightsReady: boolean;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onRetryStatus: () => void;
  onDismiss: () => void;
}) {
  const copy = () =>
    welcomeCopy[props.phase]({
      listenCount: props.listenCount,
      error: props.error,
    });

  return (
    <section
      aria-labelledby="stats-welcome-heading"
      class="card card-accent shadow-hard content-fade-in md:p-6"
    >
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <div class="eyebrow text-[var(--ink)]">Stats sync enabled</div>
          <h2
            id="stats-welcome-heading"
            class="text-display-sm mt-1 max-w-2xl font-black uppercase leading-none tracking-tighter"
          >
            {copy().title}
          </h2>
        </div>
        <Button class="btn-sm shrink-0" onClick={props.onDismiss}>
          Dismiss
        </Button>
      </div>

      <p aria-live="polite" class="mt-3 max-w-2xl text-sm font-medium leading-7">
        {copy().body}
      </p>

      <ol class="mt-5 grid gap-2 sm:grid-cols-3">
        <For each={welcomeSteps(props.phase)}>
          {(step) => (
            <li
              class={`card-sm flex items-center gap-2 px-3 py-2 text-[0.6rem] font-black uppercase tracking-widest ${stepClass(
                step.state,
              )}`}
            >
              <span
                aria-hidden="true"
                class="grid h-5 w-5 shrink-0 place-items-center border-[2px] border-current text-[0.6rem] leading-none"
              >
                <Switch>
                  <Match when={step.state === "done"}>✓</Match>
                  <Match when={step.state === "active"}>
                    <span class="animate-pulse">•</span>
                  </Match>
                </Switch>
              </span>
              {step.label}
            </li>
          )}
        </For>
      </ol>

      <WelcomeActions
        phase={props.phase}
        insightsReady={props.insightsReady}
        refreshing={props.refreshing}
        onRefresh={props.onRefresh}
        onRetryStatus={props.onRetryStatus}
      />

      <RefreshFailure message={props.refreshError} />
    </section>
  );
}
