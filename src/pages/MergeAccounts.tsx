import { useNavigate, useSearchParams } from "@solidjs/router";
import { Predicate } from "effect";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { MergeAccountSummary, MergePreview } from "~/api";
import { api, apiFailureMessage } from "~/client/api";
import {
  mergeAccountFootnote,
  mergeAccountStats,
  mergeExplanations,
  mergeFailureReason,
  mergeInitials,
  mergeOfferFailure,
  type MergeFailureReason,
} from "~/lib/merge";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabels } from "~/ui/services";

/** The offer in the URL, or null when the link was opened without one. */
function offerFrom(value: string | string[] | undefined): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The merge confirmation (T28, ARCHITECTURE §5).
 *
 * A link callback that found the identity on another account redirected here
 * with a signed, ten-minute offer. The page previews both accounts, explains
 * what the merge does, and starts the job; the live job page takes over from
 * the returned record.
 */
export default function MergeAccountsPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const [preview, setPreview] = createSignal<MergePreview | null>(null);
  const [failure, setFailure] = createSignal<MergeFailureReason | null>(null);
  const [mergeFailure, setMergeFailure] = createSignal<string | null>(null);
  const [merging, setMerging] = createSignal(false);

  const offer = createMemo(() => offerFrom(params.offer));

  onSettled(() => {
    const value = offer();

    if (value === null) {
      setFailure("invalid");

      return;
    }

    void api
      .mergePreview(value)
      .then(setPreview)
      .catch((error: unknown) => setFailure(mergeFailureReason(error)));
  });

  const cancel = () => navigate("/settings/connections");

  const merge = async () => {
    const value = offer();

    if (value === null || merging()) return;

    setMerging(true);
    setMergeFailure(null);

    try {
      const job = await api.merge(value);

      navigate("/library/jobs/" + job.id);
    } catch (error) {
      setMergeFailure(
        Predicate.isTagged(error, "TooManyActiveJobs")
          ? "You already have two jobs running. Wait for one to finish, then merge."
          : apiFailureMessage(error),
      );
    } finally {
      setMerging(false);
    }
  };

  const intro = () => {
    const current = preview();

    if (current === null) return "";

    const service = current.merged.services[0];

    return service === undefined
      ? "That sign-in created a second account. Merge them so your history, playlists and connections live in one place."
      : "You just signed in with " +
          serviceLabels[service] +
          ", and that created a second account. Merge them so your history, playlists and connections live in one place.";
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-16 pt-4 md:pt-6">
      <nav
        aria-label="Breadcrumb"
        class="hidden items-center gap-2 text-small text-mute md:flex"
      >
        <a href="/settings" class="no-underline hover:text-ink">
          Settings
        </a>
        <span aria-hidden="true">›</span>
        <a href="/settings/connections" class="no-underline hover:text-ink">
          Connections
        </a>
      </nav>

      <h1 class="text-h2 text-ink md:mt-4">You already have an account</h1>
      {/* The phone frame uses the short sentence; the desktop one names the
          service that just created the second account. */}
      <p class="mt-3 max-w-[80ch] text-body text-mute md:hidden">
        Merge them so your history and connections live in one place.
      </p>
      <p class="mt-3 hidden max-w-[80ch] text-body text-mute md:block">
        <Show
          when={preview()}
          fallback="Merge the second account so your history and connections live in one place."
        >
          {intro()}
        </Show>
      </p>

      <Show
        when={failure()}
        fallback={
          <Show
            when={preview()}
            fallback={
              <div class="mt-5 grid gap-4 md:mt-8 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:gap-8">
                <Card>
                  <div class="skeleton h-12 w-12 rounded-pill" />
                  <div class="skeleton mt-4 h-6 w-40" />
                  <div class="skeleton mt-6 h-16 w-full" />
                </Card>
                <div aria-hidden="true" />
                <Card>
                  <div class="skeleton h-12 w-12 rounded-pill" />
                  <div class="skeleton mt-4 h-6 w-40" />
                  <div class="skeleton mt-6 h-16 w-full" />
                </Card>
              </div>
            }
          >
            {(value) => (
              <>
                <div class="mt-5 grid gap-4 md:mt-8 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-stretch md:gap-8">
                  <AccountCard account={value().survivor} side="survivor" />

                  <div class="flex items-start justify-start md:items-center md:justify-center">
                    <span
                      aria-hidden="true"
                      class="grid size-8 place-items-center rounded-pill border border-line bg-surface text-mute"
                    >
                      <svg
                        viewBox="0 0 16 16"
                        class="size-4 md:hidden"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path d="M8 3v10" />
                        <path d="m4 9 4 4 4-4" />
                      </svg>
                      <svg
                        viewBox="0 0 16 16"
                        class="hidden size-4 md:block"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                      >
                        <path d="M3 8h10" />
                        <path d="m9 4 4 4-4 4" />
                      </svg>
                    </span>
                  </div>

                  <AccountCard account={value().merged} side="merged" />
                </div>

                <Card
                  class="mt-4"
                  heading="h2"
                  title={
                    <>
                      <span class="md:hidden">What happens</span>
                      <span class="hidden md:inline">What merging does</span>
                    </>
                  }
                >
                  <ul class="grid gap-3.5">
                    <For each={mergeExplanations(value())}>
                      {(item) => (
                        <li class="flex gap-3">
                          <span class="mt-0.5 shrink-0 text-up">
                            <CheckIcon />
                          </span>
                          <div>
                            <p class="text-body font-semibold text-ink">
                              {item.title}
                            </p>
                            <p class="text-small text-mute">{item.body}</p>
                          </div>
                        </li>
                      )}
                    </For>
                  </ul>
                </Card>
              </>
            )}
          </Show>
        }
      >
        {(reason) => (
          <Card class="mt-8 max-w-[62ch]">
            <p role="alert" class="text-body font-semibold text-down">
              {mergeOfferFailure(reason()).title}
            </p>
            <p class="mt-1 text-body text-mute">
              {mergeOfferFailure(reason()).description}
            </p>
            <Button variant="secondary" size="md" class="mt-4" onClick={cancel}>
              Back to connections
            </Button>
          </Card>
        )}
      </Show>

      <Show when={preview()}>
        <div class="mt-6 border-t border-line pt-6">
          <Show when={mergeFailure()}>
            {(message) => (
              <p role="alert" class="mb-4 rounded-control bg-down-bg p-3 text-small text-down">
                {message()}
              </p>
            )}
          </Show>

          <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <p class="hidden text-small text-mute md:block">
              You stay signed in. This cannot be undone, but no plays are lost.
            </p>
            <div class="flex flex-col gap-3 md:flex-row md:items-center">
              <Button
                variant="secondary"
                size="lg"
                class="order-2 md:order-1"
                onClick={cancel}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="lg"
                class="order-1 md:order-2"
                loading={merging()}
                onClick={() => void merge()}
              >
                <svg
                  viewBox="0 0 16 16"
                  class="size-4"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 8h10" />
                  <path d="m9 4 4 4-4 4" />
                </svg>
                Merge into this account
              </Button>
            </div>
          </div>
        </div>
      </Show>
    </main>
  );
}

/** One side of the merge: who it is, what it has, and what happens to it. */
function AccountCard(props: {
  account: MergeAccountSummary;
  side: "survivor" | "merged";
}) {
  const kept = () => props.side === "survivor";

  return (
    <article
      class={
        "min-w-0 rounded-tile p-pad " +
        (kept() ? "bg-surface" : "bg-prev/40")
      }
    >
      <div class="flex items-start gap-3">
        <span
          aria-hidden="true"
          class={
            "grid size-12 shrink-0 place-items-center rounded-pill text-body font-semibold text-ink " +
            (kept() ? "bg-lilac" : "bg-prev")
          }
        >
          {mergeInitials(props.account.displayName)}
        </span>
        <div class="min-w-0 flex-1">
          <h2 class="break-words text-2xl font-bold leading-tight tracking-[-0.02em] text-ink">
            {props.account.displayName}
          </h2>
          <Show when={props.account.username}>
            {(name) => (
              <p class="truncate text-small text-mute">@{name()}</p>
            )}
          </Show>
        </div>
        <span
          class={
            "shrink-0 rounded-pill px-2.5 py-1 text-small font-semibold " +
            (kept() ? "bg-up-bg text-up" : "bg-prev text-mute")
          }
        >
          {kept() ? "Keep this" : "Merged in"}
        </span>
      </div>

      <Show when={props.account.services.length > 0}>
        <ul class="mt-3 flex flex-wrap gap-2">
          <For each={props.account.services}>
            {(service) => (
              <li class="inline-flex items-center gap-1.5 rounded-pill bg-paper px-2 py-1 text-small text-ink">
                <ServiceIcon service={service} size="xs" />
                {serviceLabels[service]}
              </li>
            )}
          </For>
        </ul>
      </Show>

      <dl class="mt-3 grid grid-cols-3 gap-3 border-t border-line pt-4">
        <For each={mergeAccountStats(props.account)}>
          {(stat) => (
            <div>
              <dd class="text-xl font-bold leading-none tracking-[-0.02em] text-ink md:text-2xl">
                {stat.value}
              </dd>
              <dt class="mt-1 text-small text-mute">{stat.label}</dt>
            </div>
          )}
        </For>
      </dl>

      <p class="mt-4 text-small text-mute">
        {mergeAccountFootnote(props.side, props.account.services)}
      </p>
    </article>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      class="size-4"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m3 8.5 3.2 3.2L13 5" />
    </svg>
  );
}
