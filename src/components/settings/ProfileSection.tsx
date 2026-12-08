import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import { Predicate } from "effect";
import {
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  Show,
} from "solid-js";

import {
  UsernameCooldown,
  UsernameInvalid,
  UsernameTaken,
  type Config,
  type ListeningInsights,
  type ProfileSettingsPatch,
  type ProfileView,
  type UsernameAvailability,
} from "~/api";
import { api, apiFailureMessage } from "~/client/api";
import { rememberProfileUsername } from "~/client/profile";
import { useSession } from "~/client/session";
import { ShareMenu } from "~/components/ShareMenu";
import { PublicCardPreview } from "~/components/settings/PublicCardPreview";
import {
  formatShortDate,
  publicProfilePathFor,
  usernameReasonMessage,
} from "~/lib/settings";
import { normalizeUsername, validateUsername } from "~/lib/usernames";
import { Alert } from "~/ui/Alert";
import { Button, buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Segmented } from "~/ui/Segmented";
import { Skeleton } from "~/ui/Skeleton";
import { Switch } from "~/ui/Switch";
import { toast } from "~/ui/Toast";

/** The four periods the public page offers, in reading order. */
const periodOptions = [
  { value: "30d", label: "30 days" },
  { value: "6m", label: "6 months" },
  { value: "1y", label: "1 year" },
  { value: "all", label: "All time" },
] as const;

/**
 * Profile settings (T33): the name, the username, and what the public page
 * shows. Everything saves as it changes except the two text fields, which
 * save on Enter or when they lose focus.
 */
export function ProfileSection() {
  const session = useSession();

  const [profile, setProfile] = createSignal<ProfileView | null>(null);
  // The design's mock domain until hydration can supply the real one.
  const [publicHost, setPublicHost] = createSignal("spotistats.app");
  const [flags, setFlags] = createSignal<Config | null>(null);
  const [insights, setInsights] = createSignal<ListeningInsights | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  const [displayName, setDisplayName] = createSignal("");
  const [nameStatus, setNameStatus] = createSignal<string | null>(null);
  const [usernameDraft, setUsernameDraft] = createSignal("");
  const [availability, setAvailability] =
    createSignal<UsernameAvailability | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [usernameMessage, setUsernameMessage] = createSignal<string | null>(null);
  const [claiming, setClaiming] = createSignal(false);

  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let nameTimer: ReturnType<typeof setTimeout> | undefined;
  let checkSequence = 0;

  onCleanup(() => {
    clearTimeout(checkTimer);
    clearTimeout(nameTimer);
  });

  const sessionState = () => session.state();
  const account = () => {
    const state = sessionState();

    return state.status === "signed-in" ? state.data.account : null;
  };
  /**
   * The per-request config is the client's flag source (ARCHITECTURE §9), so a
   * flag turned on for this account shows up without a reload. The embedded
   * session snapshot is the fallback when that read fails.
   */
  const publicProfiles = () => {
    const fromConfig = flags()?.features["feature-public-profiles"];

    if (fromConfig !== undefined) return fromConfig;

    const state = sessionState();

    return (
      state.status === "signed-in" &&
      state.data.flags.features["feature-public-profiles"]
    );
  };

  const load = async () => {
    setLoading(true);
    setError(null);

    try {
      const [loaded, config] = await Promise.all([
        api.profile(),
        api.config().catch(() => null),
      ]);

      setFlags(config);
      setProfile(loaded);
      setUsernameDraft(loaded.username ?? "");
      setDisplayName(account()?.displayName ?? "");
      // The preview is the only part that needs the summary; a stats outage
      // must not stop someone editing their settings.
      setInsights(
        await api.insights({ range: loaded.period }).catch(() => null),
      );
      rememberProfileUsername(loaded.username);
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  onSettled(() => {
    setPublicHost(location.host);
    void load();
  });

  const patch = async (value: ProfileSettingsPatch) => {
    try {
      const updated = await api.updateProfile(value);

      setProfile(updated);

      if (value.period !== undefined) {
        setInsights(
          await api.insights({ range: updated.period }).catch(() => null),
        );
      }
    } catch (cause) {
      toast("Couldn't save that setting", {
        description: apiFailureMessage(cause),
      });
    }
  };

  const saveDisplayName = async () => {
    const value = displayName().trim();
    const current = account()?.displayName ?? "";

    if (value === "" || value === current) {
      setDisplayName(current);

      return;
    }

    try {
      await api.updateProfile({ displayName: value });

      const state = sessionState();

      if (state.status === "signed-in") {
        session.set({
          ...state.data,
          account: { ...state.data.account, displayName: value },
        });
      }

      setNameStatus("Saved");
      clearTimeout(nameTimer);
      nameTimer = setTimeout(() => setNameStatus(null), 2_000);
    } catch (cause) {
      setDisplayName(current);
      toast("Couldn't save your name", {
        description: apiFailureMessage(cause),
      });
    }
  };

  const checkName = (raw: string) => {
    const name = normalizeUsername(raw);

    setUsernameMessage(null);
    setAvailability(null);
    clearTimeout(checkTimer);
    checkSequence += 1;

    if (name === "" || name === (profile()?.username ?? "")) {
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

    try {
      const updated = await api.claimUsername(name);

      setProfile(updated);
      setUsernameDraft(updated.username ?? name);
      setAvailability(null);
      rememberProfileUsername(updated.username);
      toast("Username saved", {
        description: `Your page is ${location.host}${publicProfilePathFor(name)}.`,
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

  const currentName = () => profile()?.username ?? null;
  const nameChanged = () =>
    normalizeUsername(usernameDraft()) !== (currentName() ?? "");

  const shareUrl = () => {
    const name = currentName();

    return name === null ? "" : `${location.origin}${publicProfilePathFor(name)}`;
  };

  const shareable = () => currentName() !== null && profile()?.isPublic === true;

  const publicDescription = () => {
    if (currentName() === null) {
      return "Claim a username first; then anyone with the link can open your page.";
    }

    return profile()?.isPublic === true
      ? "Anyone with the link can open your page. Search engines are asked not to index it."
      : "Your page is private. Only you can open it.";
  };

  const copyLink = async () => {
    if (!shareable()) return;

    try {
      await navigator.clipboard.writeText(shareUrl());
      toast("Link copied", { description: shareUrl() });
    } catch (cause) {
      toast("Couldn't copy the link", {
        description: apiFailureMessage(cause),
      });
    }
  };

  const cooldown = () => {
    const at = profile()?.nextRenameAt;

    return at === null || at === undefined || at <= Date.now()
      ? null
      : at;
  };

  return (
    <Show
      when={!loading()}
      fallback={
        <div class="space-y-gap" aria-busy="true">
          <Skeleton class="h-72 rounded-tile" />
          <Skeleton class="h-64 rounded-tile" />
        </div>
      }
    >
      <Show
        when={error() === null}
        fallback={
          <Alert tone="danger" title="Couldn't load your profile">
            <p>{error()}</p>
            <button
              type="button"
              class={`${buttonStyles("secondary", "sm")} mt-3`}
              onClick={() => void load()}
            >
              Retry
            </button>
          </Alert>
        }
      >
        <div class="grid gap-gap xl:grid-cols-[minmax(0,1fr)_329px] xl:items-start">
          {/* `contents` lets the phone order the preview between the two
              cards; from xl the wrapper is a real column again. */}
          <div class="contents xl:block xl:min-w-0 xl:space-y-gap">
            <Card title="Profile" class="order-1 min-w-0">
              <div class="space-y-4">
                <Field>
                  <div class="flex items-baseline justify-between gap-3">
                    <FieldLabel>Display name</FieldLabel>
                    <Show when={nameStatus()}>
                      {(status) => (
                        <span class="text-small text-mute" role="status">
                          {status()}
                        </span>
                      )}
                    </Show>
                  </div>
                  <Input
                    value={displayName()}
                    onValueChange={setDisplayName}
                    onBlur={() => void saveDisplayName()}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void saveDisplayName();

                        if (event.target instanceof HTMLInputElement) {
                          event.target.blur();
                        }
                      }
                    }}
                    autocomplete="name"
                    maxlength={80}
                  />
                </Field>

                <Show when={publicProfiles()}>
                  <Field>
                    <FieldLabel>Username</FieldLabel>
                    <div class="relative">
                      <span class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute">
                        @
                      </span>
                      <Input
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
                          }
                        }}
                        autocomplete="username"
                        spellcheck={false}
                        placeholder="yourname"
                        aria-describedby="username-help"
                      />
                      <div class="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                        <Show when={badge()}>
                          {(value) => (
                            <span
                              role="status"
                              class={`rounded-pill px-2 py-0.5 text-small font-medium ${value().tone}`}
                            >
                              {value().label}
                            </span>
                          )}
                        </Show>
                        <Show
                          when={nameChanged() && normalizeUsername(usernameDraft()) !== ""}
                        >
                          <button
                            type="button"
                            aria-label="Save username"
                            disabled={claiming() || checking()}
                            onClick={() => void claim()}
                            class="-mr-2 grid size-11 place-items-center rounded-control border-0 bg-transparent p-0 text-mute transition-colors hover:bg-prev hover:text-ink disabled:opacity-40"
                          >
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
                              <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
                              <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
                            </svg>
                          </button>
                        </Show>
                      </div>
                    </div>
                    <p id="username-help" class="mt-1.5 text-small text-mute">
                      {publicHost()}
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
                        <p class="mt-2 text-small text-mute">
                          You can rename again on {formatShortDate(at())}.
                        </p>
                      )}
                    </Show>
                  </Field>

                  <div class="border-t border-line pt-4">
                    <Switch
                      label="Show my avatar"
                      description="The initials tile next to your name on the public page."
                      checked={profile()?.showAvatar === true}
                      onCheckedChange={(checked) =>
                        void patch({ showAvatar: checked })
                      }
                    />
                  </div>

                  <div class="border-t border-line pt-4">
                    <Switch
                      label="Public profile"
                      description={publicDescription()}
                      checked={profile()?.isPublic === true}
                      disabled={currentName() === null}
                      onCheckedChange={(checked) =>
                        void patch({ isPublic: checked })
                      }
                    />
                  </div>
                </Show>
              </div>
            </Card>

            <Show when={publicProfiles()}>
              <Card
                title="What the public page shows"
                class="order-3 min-w-0"
                action={
                  <Show
                    when={shareable()}
                    fallback={<span>Preview</span>}
                  >
                    <a
                      class="no-underline text-small font-semibold text-cobalt hover:underline"
                      href={publicProfilePathFor(currentName() ?? "")}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Preview
                    </a>
                  </Show>
                }
              >
                <div class="space-y-4">
                  <Switch
                    label="Totals"
                    description="Listens, hours and streak"
                    checked={profile()?.showTotals === true}
                    onCheckedChange={(checked) =>
                      void patch({ showTotals: checked })
                    }
                  />
                  <Switch
                    label="Top artists"
                    description="Your five most-played artists"
                    checked={profile()?.showTopArtists === true}
                    onCheckedChange={(checked) =>
                      void patch({ showTopArtists: checked })
                    }
                  />
                  <Switch
                    label="Top tracks"
                    description="Your five most-played tracks"
                    checked={profile()?.showTopTracks === true}
                    onCheckedChange={(checked) =>
                      void patch({ showTopTracks: checked })
                    }
                  />
                </div>

                <div class="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
                  <p class="text-body font-semibold text-ink">Period shown</p>
                  <Segmented
                    options={periodOptions}
                    value={profile()?.period ?? "30d"}
                    onValueChange={(value) => void patch({ period: value })}
                    label="Period shown on your public page"
                    class="w-full sm:w-auto"
                  />
                </div>
              </Card>
            </Show>
          </div>

          <Show when={publicProfiles()}>
            <aside class="order-2 min-w-0 space-y-3">
              <PublicCardPreview
                displayName={displayName() || (account()?.displayName ?? "")}
                username={currentName()}
                profile={profile()}
                insights={insights()}
                avatarUrl={account()?.avatarUrl ?? null}
              />
              <div class="grid grid-cols-2 gap-2">
                <Button
                  variant="secondary"
                  disabled={!shareable()}
                  onClick={() => void copyLink()}
                >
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
                    <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
                    <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
                  </svg>
                  Copy link
                </Button>
                <ShareMenu
                  disabled={!shareable()}
                  variant="primary"
                  size="md"
                  class="border-ink bg-ink text-white hover:bg-ink/90"
                  heading="Share your profile"
                  url={shareUrl()}
                  title={`${displayName() || (account()?.displayName ?? "Spotistats")} on Spotistats`}
                  downloadUrl="/api/me/card.png"
                  downloadName={`spotistats-${currentName() ?? "card"}.png`}
                />
              </div>
            </aside>
          </Show>
        </div>
      </Show>
    </Show>
  );
}
