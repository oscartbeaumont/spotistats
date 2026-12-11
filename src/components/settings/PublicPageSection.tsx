import { Checkbox, CheckboxIndicator } from "@ui-sdk/solid/checkbox";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { createInputController, Input } from "@ui-sdk/solid/input";
import { Predicate } from "effect";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import {
  UsernameCooldown,
  UsernameInvalid,
  UsernameTaken,
  type ProfileSettingsPatch,
  type ProfileView,
  type PublicSummaryPeriod,
  type SessionIdentity,
  type UsernameAvailability,
} from "~/api";
import { api, apiFailureMessage } from "~/client/api";
import { rememberProfileUsername } from "~/client/profile";
import { ShareMenu } from "~/components/ShareMenu";
import {
  formatShortDate,
  periodLabels,
  publicPeriodOrder,
  publicProfilePathFor,
  togglePublicPeriod,
  usernameReasonMessage,
} from "~/lib/settings";
import { normalizeUsername, validateUsername } from "~/lib/usernames";
import { Avatar } from "~/ui/Avatar";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { Skeleton } from "~/ui/Skeleton";
import { serviceLabel } from "~/ui/services";
import { Switch } from "~/ui/Switch";
import { toast } from "~/ui/Toast";

/** One divided row inside the section's card. */
const row = "py-4 first:pt-0 last:pb-0";

/** One choice in the avatar picker, selected or not. */
const avatarChoiceClass = (selected: boolean) =>
  `flex min-h-14 items-center gap-2.5 rounded-control border px-3 py-2 text-left transition-colors ${
    selected ? "border-cobalt/40 bg-cobalt/5" : "border-line hover:bg-prev/50"
  }`;

/**
 * The public page (T33): the handle that publishes it, then what it shows.
 *
 * A handle is what makes the page live; there is no separate on/off switch.
 * Removing the handle is how the page goes offline. Every data block is opt-in,
 * so a page with all of them off shows only the name. There is no preview:
 * the real page is one Open away.
 */
export function PublicPageSection(props: {
  profile: ProfileView | null;
  loading: boolean;
  /** The host the page lives on, e.g. spotistats.app. */
  publicHost: string;
  displayName: string;
  /** The connected accounts whose avatar can be published. */
  identities: readonly SessionIdentity[];
  onProfile: (updated: ProfileView) => void;
  patch: (value: ProfileSettingsPatch) => Promise<void>;
}) {
  const [editing, setEditing] = createSignal(false);
  const [usernameDraft, setUsernameDraft] = createSignal("");
  const [availability, setAvailability] =
    createSignal<UsernameAvailability | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [usernameMessage, setUsernameMessage] = createSignal<string | null>(null);
  const [claiming, setClaiming] = createSignal(false);
  const [removeOpen, setRemoveOpen] = createSignal(false);
  const [removing, setRemoving] = createSignal(false);

  const usernameInput = createInputController();

  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let checkSequence = 0;

  onCleanup(() => clearTimeout(checkTimer));

  const currentName = () => props.profile?.username ?? null;
  const live = () => currentName() !== null;
  /** The claim form shows when there is no handle, or while renaming. */
  const showForm = () => !live() || editing();
  const nameChanged = () =>
    normalizeUsername(usernameDraft()) !== (currentName() ?? "");

  const pageUrl = () => {
    const name = currentName();

    return name === null ? "" : `${location.origin}${publicProfilePathFor(name)}`;
  };

  const pageLabel = (name: string) =>
    `${props.publicHost}${publicProfilePathFor(name)}`;

  const cooldown = () => {
    const at = props.profile?.nextRenameAt;

    return at === null || at === undefined || at <= Date.now() ? null : at;
  };

  const periods = () => props.profile?.periods ?? ["30d"];

  const sharesNoData = () => {
    const current = props.profile;

    return (
      current !== null &&
      !current.showTotals &&
      !current.showTopArtists &&
      !current.showTopTracks
    );
  };

  const resetCheck = () => {
    checkSequence += 1;
    clearTimeout(checkTimer);
    setChecking(false);
    setAvailability(null);
    setUsernameMessage(null);
  };

  const startEditing = () => {
    resetCheck();
    setUsernameDraft(currentName() ?? "");
    setEditing(true);
    queueMicrotask(() => usernameInput.focus());
  };

  const cancelEditing = () => {
    resetCheck();
    setUsernameDraft("");
    setEditing(false);
  };

  const checkName = (raw: string) => {
    const name = normalizeUsername(raw);

    setUsernameMessage(null);
    setAvailability(null);
    clearTimeout(checkTimer);
    checkSequence += 1;

    if (name === "" || name === (currentName() ?? "")) {
      setChecking(false);

      return;
    }

    const local = validateUsername(name);

    if (local !== "ok") {
      setChecking(false);
      setAvailability({ available: false, reason: local.reason });

      return;
    }

    setChecking(true);
    const sequence = checkSequence;

    checkTimer = setTimeout(() => {
      void (async () => {
        try {
          const answer = await api.usernameAvailable(name);

          if (sequence === checkSequence) setAvailability(answer);
        } catch (cause) {
          if (sequence === checkSequence) {
            setUsernameMessage(apiFailureMessage(cause));
          }
        } finally {
          if (sequence === checkSequence) setChecking(false);
        }
      })();
    }, 350);
  };

  const claim = async () => {
    const name = normalizeUsername(usernameDraft());
    const local = validateUsername(name);

    if (name === "" || claiming() || !nameChanged()) return;

    if (local !== "ok") {
      setUsernameMessage(usernameReasonMessage(local.reason));

      return;
    }

    // A check already in flight belongs to the old draft; its answer must not
    // land on the name we are about to save.
    checkSequence += 1;
    clearTimeout(checkTimer);
    setChecking(false);
    setClaiming(true);
    setUsernameMessage(null);

    const renaming = live();

    try {
      const updated = await api.claimUsername(name);

      props.onProfile(updated);
      setUsernameDraft("");
      setAvailability(null);
      setEditing(false);
      rememberProfileUsername(updated.username);
      toast(renaming ? "Username changed" : "Your page is live", {
        description: pageLabel(updated.username ?? name),
      });
    } catch (cause) {
      if (cause instanceof UsernameInvalid) {
        setUsernameMessage(usernameReasonMessage(cause.reason));
      } else if (cause instanceof UsernameTaken) {
        setUsernameMessage("That name is taken. Try another.");
      } else if (cause instanceof UsernameCooldown) {
        setUsernameMessage(
          `You can rename again on ${formatShortDate(cause.retryAt)}.`,
        );
      } else if (Predicate.isTagged(cause, "RateLimited")) {
        setUsernameMessage("Too many checks. Wait a minute and try again.");
      } else {
        setUsernameMessage(apiFailureMessage(cause));
      }
    } finally {
      setClaiming(false);
    }
  };

  const removeUsername = async () => {
    if (removing()) return;

    setRemoving(true);

    try {
      const updated = await api.unsetUsername();

      props.onProfile(updated);
      rememberProfileUsername(updated.username);
      setRemoveOpen(false);
      setEditing(false);
      setUsernameDraft("");
      resetCheck();
      toast("Your page is offline", {
        description: "Your old username is held for 30 days.",
      });
    } catch (cause) {
      toast("Couldn't remove your username", {
        description: apiFailureMessage(cause),
      });
    } finally {
      setRemoving(false);
    }
  };

  const nameFeedback = createMemo(() => {
    const answer = availability();

    if (answer !== null) {
      if (answer.reason !== null) return usernameReasonMessage(answer.reason);
      if (!answer.available) return "That name is taken. Try another.";
    }

    return usernameMessage();
  });

  const badge = createMemo(() => {
    if (checking()) return { label: "Checking…", tone: "text-mute bg-prev" };

    const answer = availability();

    if (answer === null || answer.reason !== null) return null;

    return answer.available
      ? { label: "Available", tone: "text-up bg-up-bg" }
      : { label: "Taken", tone: "text-down bg-down-bg" };
  });

  const canSave = () =>
    nameChanged() &&
    normalizeUsername(usernameDraft()) !== "" &&
    !checking() &&
    availability()?.available !== false;

  const avatarService = () => props.profile?.avatarService ?? null;
  const avatarChoices = () =>
    props.identities.filter((identity) => identity.avatarUrl !== null);
  /**
   * A disconnected service (or one whose picture disappeared) leaves the
   * stored choice unusable; the picker then shows Default, which is what the
   * page actually renders.
   */
  const selectedAvatar = () => {
    const service = avatarService();

    return service !== null &&
      avatarChoices().some((identity) => identity.service === service)
      ? service
      : null;
  };


  const setPeriod = (period: PublicSummaryPeriod, on: boolean) => {
    const next = togglePublicPeriod(periods(), period, on);

    if (next.join() === periods().join()) return;

    void props.patch({ periods: next });
  };

  return (
    <Card>
      <Show
        when={!props.loading}
        fallback={
          <div class="space-y-4" aria-busy="true">
            <div class="space-y-1.5">
              <Skeleton class="h-4 w-24" />
              <Skeleton class="h-11 w-full" />
            </div>
            <Skeleton class="h-10 w-full" />
            <Skeleton class="h-10 w-full" />
            <Skeleton class="h-10 w-full" />
          </div>
        }
      >
        <div class="divide-y divide-line">
          {/* The handle: the page's address and its on/off switch in one. */}
          <div class={row}>
            <Show
              when={showForm()}
              fallback={
                <div class="space-y-3">
                  <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
                    <div class="min-w-0">
                      <p class="flex items-center gap-2 text-body font-semibold text-ink">
                        <span
                          class="size-2 shrink-0 rounded-full bg-up"
                          aria-hidden="true"
                        />
                        Live as @{currentName()}
                      </p>
                      <a
                        href={publicProfilePathFor(currentName() ?? "")}
                        target="_blank"
                        rel="noopener"
                        class="mt-1 block break-all text-small text-mute underline decoration-line underline-offset-4 hover:text-ink"
                      >
                        {pageLabel(currentName() ?? "")}
                      </a>
                    </div>
                    <div class="flex shrink-0 items-center gap-2">
                      <ShareMenu
                        variant="secondary"
                        size="sm"
                        heading="Share your profile"
                        url={pageUrl()}
                        title={`${props.displayName || "Spotistats"} on Spotistats`}
                        downloadUrl="/api/me/card.png"
                        downloadName={`spotistats-${currentName() ?? "card"}.png`}
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={cooldown() !== null}
                        onClick={startEditing}
                      >
                        Edit
                      </Button>
                    </div>
                  </div>
                  <p class="text-small text-mute">
                    Anyone with the link can open your page. It can also
                    appear in search results.
                  </p>
                  <Show when={cooldown()}>
                    {(at) => (
                      <p class="text-small text-mute">
                        You can change your username again on{" "}
                        {formatShortDate(at())}.
                      </p>
                    )}
                  </Show>
                </div>
              }
            >
              <Field>
                <FieldLabel>Username</FieldLabel>
                <Show when={!live()}>
                  <p class="text-small text-mute">
                    Your page is offline. Claim a username to publish it.
                  </p>
                </Show>
                <div class="relative mt-1.5">
                  <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute">
                    @
                  </span>
                  <Input
                    controller={usernameInput}
                    class="pl-7 pr-28"
                    value={usernameDraft()}
                    onValueChange={(value: string) => {
                      setUsernameDraft(value);
                      checkName(value);
                    }}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void claim();
                      } else if (event.key === "Escape" && editing()) {
                        event.preventDefault();
                        cancelEditing();
                      }
                    }}
                    autocomplete="username"
                    spellcheck={false}
                    placeholder="yourname"
                    aria-describedby="username-destination"
                  />
                  <Show when={badge()}>
                    {(value) => (
                      <span
                        role="status"
                        class={`absolute right-2 top-1/2 -translate-y-1/2 rounded-pill px-2 py-0.5 text-small font-medium ${value().tone}`}
                      >
                        {value().label}
                      </span>
                    )}
                  </Show>
                </div>
                <p
                  id="username-destination"
                  class="mt-1.5 break-all text-small text-mute"
                >
                  {props.publicHost}
                  {publicProfilePathFor(
                    normalizeUsername(usernameDraft()) || "yourname",
                  )}
                </p>
                <Show when={nameChanged() && nameFeedback()}>
                  {(message) => (
                    <p class="mt-1 text-small text-down" role="alert">
                      {message()}
                    </p>
                  )}
                </Show>
                <Show when={cooldown()}>
                  {(at) => (
                    <p class="mt-1 text-small text-mute">
                      You can rename again on {formatShortDate(at())}.
                    </p>
                  )}
                </Show>
                <Show when={editing()}>
                  <p class="mt-3 rounded-control bg-prev px-3 py-2 text-small text-ink">
                    Changing your username changes your public link. Your old
                    name is held for 30 days, then anyone can claim it.
                  </p>
                </Show>
                <div class="mt-3 flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={!canSave()}
                    loading={claiming()}
                    onClick={() => void claim()}
                  >
                    {editing() ? "Save" : "Claim username"}
                  </Button>
                  <Show when={editing()}>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={claiming()}
                      onClick={cancelEditing}
                    >
                      Cancel
                    </Button>
                  </Show>
                </div>

                {/* The destructive action lives inside Edit, where the name
                    being removed is the one in front of the person. */}
                <Show when={editing() && live()}>
                  <div class="mt-4 flex flex-col gap-2 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                    <div class="min-w-0">
                      <p class="text-body font-semibold text-ink">
                        Remove username
                      </p>
                      <p class="mt-0.5 text-small text-mute">
                        Takes your page offline and holds the name for 30 days.
                      </p>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      class="self-start"
                      onClick={() => setRemoveOpen(true)}
                    >
                      Remove username
                    </Button>
                  </div>
                </Show>
              </Field>
            </Show>
          </div>

          <div class={row}>
            <h3 class="text-body font-semibold text-ink">Avatar</h3>
            <p class="mt-1 text-small text-mute">
              Shown next to your name on your public page.
            </p>
            <div
              role="group"
              aria-label="Public avatar"
              class="mt-3 flex flex-wrap gap-2"
            >
              <button
                type="button"
                aria-pressed={selectedAvatar() === null ? "true" : "false"}
                onClick={() => void props.patch({ avatarService: null })}
                class={avatarChoiceClass(selectedAvatar() === null)}
              >
                <Avatar name={props.displayName || "You"} size="md" />
                <span class="min-w-0">
                  <span class="block text-body font-medium text-ink">
                    Default
                  </span>
                  <span class="block text-small text-mute">Initials</span>
                </span>
              </button>
              <For each={avatarChoices()}>
                {(identity) => (
                  <button
                    type="button"
                    aria-pressed={
                      selectedAvatar() === identity.service ? "true" : "false"
                    }
                    onClick={() =>
                      void props.patch({ avatarService: identity.service })
                    }
                    class={avatarChoiceClass(
                      selectedAvatar() === identity.service,
                    )}
                  >
                    <Avatar
                      name={identity.displayName ?? props.displayName}
                      src={identity.avatarUrl}
                      size="md"
                    />
                    <span class="min-w-0">
                      <span class="block text-body font-medium text-ink">
                        {serviceLabel(identity.service)}
                      </span>
                      <span class="block max-w-36 truncate text-small text-mute">
                        {identity.displayName ?? "Connected account"}
                      </span>
                    </span>
                  </button>
                )}
              </For>
            </div>
            <Show when={avatarChoices().length === 0}>
              <p class="mt-2 text-small text-mute">
                Connect a service with a profile picture, or keep the initials.
              </p>
            </Show>
          </div>

          <div class={row}>
            <h3 class="text-body font-semibold text-ink">What it shows</h3>
            <p class="mt-1 text-small text-mute">
              Listening data is opt-in. Nothing is shared until you turn it on.
            </p>
            <div class="mt-4 space-y-4">
              <Switch
                label="Totals"
                description="Listens, hours and streak"
                checked={props.profile?.showTotals === true}
                onCheckedChange={(checked) =>
                  void props.patch({ showTotals: checked })
                }
              />
              <Switch
                label="Top artists"
                description="Your five most-played artists"
                checked={props.profile?.showTopArtists === true}
                onCheckedChange={(checked) =>
                  void props.patch({ showTopArtists: checked })
                }
              />
              <Switch
                label="Top tracks"
                description="Your five most-played tracks"
                checked={props.profile?.showTopTracks === true}
                onCheckedChange={(checked) =>
                  void props.patch({ showTopTracks: checked })
                }
              />
            </div>
            <Show when={sharesNoData()}>
              <p class="mt-4 text-small text-mute" role="status">
                Your page shows only your name and avatar, with no listening
                data.
              </p>
            </Show>
          </div>

          <fieldset class={`${row} m-0 min-w-0 border-0 px-0`}>
            <legend class="float-left w-full p-0 text-body font-semibold text-ink">
              Periods
            </legend>
            <p class="clear-left pt-1 text-small text-mute">
              Visitors can switch between the periods you choose.
            </p>
            <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <For each={publicPeriodOrder}>
                {(period) => {
                  const checked = () => periods().includes(period);
                  const last = () => checked() && periods().length === 1;

                  return (
                    <label
                      class={`flex min-h-11 items-center gap-2.5 rounded-control border px-3 text-body transition-colors ${
                        checked()
                          ? "border-cobalt/40 bg-cobalt/5 text-ink"
                          : "border-line text-ink hover:bg-prev/50"
                      } ${last() ? "cursor-default" : "cursor-pointer"}`}
                    >
                      <Checkbox
                        checked={checked()}
                        readOnly={last()}
                        value={period}
                        aria-label={periodLabels[period]}
                        aria-describedby={
                          last() ? "public-periods-minimum" : undefined
                        }
                        onCheckedChange={() =>
                          setPeriod(period, !checked())
                        }
                      >
                        <CheckboxIndicator>
                          <svg
                            class="size-3.5"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2.5"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M20 6 9 17l-5-5" />
                          </svg>
                        </CheckboxIndicator>
                      </Checkbox>
                      {periodLabels[period]}
                    </label>
                  );
                }}
              </For>
            </div>
            <Show when={periods().length === 1}>
              <p id="public-periods-minimum" class="mt-2 text-small text-mute">
                At least one period stays on.
              </p>
            </Show>
          </fieldset>

        </div>
      </Show>

      <Dialog open={removeOpen()} onOpenChange={(open) => setRemoveOpen(open)}>
        <DialogContent
          title="Remove your username?"
          description={`Your public page goes offline immediately. For 30 days ${pageLabel(currentName() ?? "")} is held for you and stops showing your page; after that, anyone can claim the name.`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setRemoveOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={removing()}
                onClick={() => void removeUsername()}
              >
                Remove username
              </Button>
            </>
          }
        >
          <p class="text-body text-mute">
            Your settings, listening history and connections are not affected.
          </p>
        </DialogContent>
      </Dialog>
    </Card>
  );
}