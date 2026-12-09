import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { createInputController, Input } from "@ui-sdk/solid/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select";
import { Predicate } from "effect";
import {
  createMemo,
  createSignal,
  For,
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
  contactEmailOptions,
  contactEmailVerificationLabel,
  defaultContactEmailOption,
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

const customContactValue = "__custom__";

/**
 * Profile settings (T33): the account details, then the public page. Two
 * sibling cards of divided rows; the preview sits at the foot of the public
 * card so it reads as a check on the toggles above it, not a second column.
 * Everything saves as it changes except the text fields, which save on Enter
 * or when they lose focus.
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
  const [contactChoice, setContactChoice] = createSignal(customContactValue);
  const [customContactEmail, setCustomContactEmail] = createSignal("");
  const [customContactError, setCustomContactError] = createSignal<string | null>(
    null,
  );
  const [usernameDraft, setUsernameDraft] = createSignal("");
  const [availability, setAvailability] =
    createSignal<UsernameAvailability | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [usernameMessage, setUsernameMessage] = createSignal<string | null>(null);
  const [claiming, setClaiming] = createSignal(false);

  const contactInput = createInputController();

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
  const sessionIdentities = () => {
    const state = sessionState();

    return state.status === "signed-in" ? state.data.identities : [];
  };
  const contactOptions = createMemo(() =>
    contactEmailOptions(sessionIdentities()),
  );
  const contactItems = () => [
    ...contactOptions().map((option) => ({
      value: option.email.toLowerCase(),
      label: `${option.email} — ${contactEmailVerificationLabel(option)}`,
    })),
    { value: customContactValue, label: "Use a custom address" },
  ];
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
      syncContactChoice(loaded);

      // The field is required, so a profile that predates the default (or
      // lost its address) takes the first linked one now.
      const fallback = defaultContactEmailOption(sessionIdentities());

      if (loaded.contactEmail === null && fallback !== null) {
        await saveContact(fallback.email);
      }

      setUsernameDraft(loaded.username ?? "");
      setDisplayName(account()?.displayName ?? "");
      rememberProfileUsername(loaded.username);

      // The form is ready now. The preview is the only part that needs the
      // summary, so a slow or failed stats read must not keep the fields in a
      // skeleton.
      setLoading(false);

      // The custom input is the only path when no connection has an address,
      // so put the cursor there once the field exists.
      if (loaded.contactEmail === null && fallback === null) {
        queueMicrotask(() => contactInput.focus());
      }

      setInsights(
        await api.insights({ range: loaded.period }).catch(() => null),
      );
    } catch (cause) {
      setError(apiFailureMessage(cause));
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

  const syncContactChoice = (current: ProfileView) => {
    setCustomContactError(null);

    if (current.contactEmail === null) {
      const fallback = defaultContactEmailOption(sessionIdentities());

      setCustomContactEmail("");

      if (fallback !== null) {
        setContactChoice(fallback.email.toLowerCase());

        return;
      }

      setContactChoice(customContactValue);
      queueMicrotask(() => contactInput.focus());

      return;
    }

    const match = contactOptions().find(
      (option) =>
        option.email.toLowerCase() === current.contactEmail?.toLowerCase(),
    );

    if (match === undefined) {
      setContactChoice(customContactValue);
      setCustomContactEmail(current.contactEmail);

      return;
    }

    setContactChoice(match.email.toLowerCase());
    setCustomContactEmail("");
  };

  const saveContact = async (value: string) => {
    try {
      const updated = await api.updateProfile({ contactEmail: value });

      setProfile(updated);
      syncContactChoice(updated);
    } catch (cause) {
      toast("Couldn't save your contact email", {
        description: apiFailureMessage(cause),
      });

      const current = profile();

      if (current !== null) syncContactChoice(current);
    }
  };

  const saveCustomContact = async () => {
    const value = customContactEmail().trim();
    const current = profile()?.contactEmail ?? null;

    // Emptying the box is not a way to clear a required field.
    if (value === "") {
      setCustomContactError("Enter an email address.");

      return;
    }

    setCustomContactError(null);

    if (value === current) {
      setCustomContactEmail(current);

      return;
    }

    await saveContact(value);
  };

  const chooseContact = (value: string) => {
    if (value === customContactValue) {
      setContactChoice(customContactValue);
      setCustomContactError(null);
      queueMicrotask(() => contactInput.focus());

      return;
    }

    const option = contactOptions().find(
      (candidate) => candidate.email.toLowerCase() === value,
    );

    if (option === undefined) return;

    setContactChoice(value);
    setCustomContactEmail("");
    void saveContact(option.email);
  };

  const currentContactOption = () => {
    const email = profile()?.contactEmail;

    if (email === null || email === undefined) return null;

    return (
      contactOptions().find(
        (option) => option.email.toLowerCase() === email.toLowerCase(),
      ) ?? null
    );
  };

  const contactVerification = () => {
    const current = profile();

    if (current === null || current.contactEmail === null) return null;

    if (!current.contactEmailVerified) return "Not verified";

    const option = currentContactOption();

    return option === null
      ? "Verified"
      : contactEmailVerificationLabel(option);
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
      return "Claim a username first.";
    }

    return profile()?.isPublic === true
      ? "Anyone with the link can open it. Search engines are asked not to index it."
      : "Private. Only you can open it.";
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

  /** One divided row inside a settings card. */
  const row = "py-4 first:pt-0 last:pb-0";

  return (
    <div class="space-y-gap">
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" title="Couldn't load your profile">
            <p>{message()}</p>
            <button
              type="button"
              class={`${buttonStyles("secondary", "sm")} mt-3`}
              onClick={() => void load()}
            >
              Retry
            </button>
          </Alert>
        )}
      </Show>

      <Show when={error() === null}>
        <Card>
          <Show
            when={!loading()}
            fallback={
              <div class="space-y-4" aria-busy="true">
                <div class="space-y-1.5">
                  <Skeleton class="h-4 w-28" />
                  <Skeleton class="h-11 w-full" />
                </div>
                <div class="space-y-1.5">
                  <Skeleton class="h-4 w-24" />
                  <Skeleton class="h-11 w-full" />
                </div>
                <Skeleton class="h-12 w-full" />
              </div>
            }
          >
            <div class="divide-y divide-line">
              <Field class={row}>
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

              <Field class={row}>
                <div class="flex items-baseline justify-between gap-3">
                  <FieldLabel>Contact email</FieldLabel>
                  <Show when={profile()?.contactEmail === null}>
                    <span class="text-small font-medium text-down">
                      Required
                    </span>
                  </Show>
                </div>

                <Show when={contactOptions().length > 0}>
                  <Select
                    items={contactItems()}
                    value={contactChoice()}
                    onValueChange={(value) => {
                      if (value !== null) chooseContact(value);
                    }}
                  >
                    <SelectTrigger class="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-control border border-line bg-surface px-3 text-left text-body text-ink">
                      <SelectValue class="block min-w-0 truncate" />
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
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </SelectTrigger>
                    <SelectContent class="min-w-[var(--anchor-width)] rounded-tile border border-line bg-surface p-1.5 font-sans text-body shadow-[0_18px_40px_rgb(18_18_18_/_0.16)]">
                      <For each={contactItems()}>
                        {(item) => (
                          <SelectItem
                            value={item.value}
                            class="cursor-pointer rounded-control px-3 py-2 outline-none data-highlighted:bg-prev"
                          >
                            {item.label}
                          </SelectItem>
                        )}
                      </For>
                    </SelectContent>
                  </Select>
                </Show>

                <Show
                  when={
                    contactOptions().length === 0 ||
                    contactChoice() === customContactValue
                  }
                >
                  <div class={contactOptions().length > 0 ? "mt-2" : undefined}>
                    <Input
                      controller={contactInput}
                      type="email"
                      value={customContactEmail()}
                      onValueChange={(value: string) => {
                        setCustomContactEmail(value);
                        setCustomContactError(null);
                      }}
                      onBlur={() => void saveCustomContact()}
                      onKeyDown={(event: KeyboardEvent) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void saveCustomContact();

                          if (event.target instanceof HTMLInputElement) {
                            event.target.blur();
                          }
                        }
                      }}
                      placeholder="you@example.com"
                      autocomplete="email"
                      maxlength={254}
                      required
                      aria-label="Contact email"
                      aria-invalid={
                        customContactError() !== null ? "true" : undefined
                      }
                    />
                  </div>
                  <Show when={customContactError()}>
                    {(message) => (
                      <p class="mt-1 text-small text-down" role="alert">
                        {message()}
                      </p>
                    )}
                  </Show>
                </Show>

                <Show
                  when={profile()?.contactEmail}
                  fallback={
                    <Show when={profile()?.contactEmail === null}>
                      <p class="mt-1.5 text-small text-mute">
                        Required for account emails.
                      </p>
                    </Show>
                  }
                >
                  {(email) => (
                    <div class="mt-1.5 space-y-1 text-small">
                      <p class="min-w-0 break-words text-mute">
                        <span
                          class={
                            profile()?.contactEmailVerified
                              ? "font-medium text-up"
                              : undefined
                          }
                        >
                          {contactVerification()}
                        </span>
                        {/* The select already shows a linked address; only a
                            custom one needs repeating once it is saved. */}
                        <Show when={currentContactOption() === null}>
                          {" · "}
                          {email()}
                        </Show>
                      </p>
                      <Show when={profile()?.contactEmailVerified === false}>
                        <p class="text-mute">
                          We won't send product emails until a linked account
                          verifies this address.
                        </p>
                      </Show>
                    </div>
                  )}
                </Show>
              </Field>

              <div class={row}>
                <Switch
                  label="Product updates and listening recaps"
                  description="Occasional emails about new features and your listening."
                  checked={profile()?.marketingEmails === true}
                  onCheckedChange={(checked) =>
                    void patch({ marketingEmails: checked })
                  }
                />
              </div>
            </div>
          </Show>
        </Card>

        <Show when={publicProfiles()}>
          <Card title="Public page" heading="h3">
            <Show
              when={!loading()}
              fallback={
                <div class="space-y-4" aria-busy="true">
                  <Skeleton class="h-11 w-full" />
                  <Skeleton class="h-10 w-full" />
                  <Skeleton class="h-10 w-full" />
                  <Skeleton class="h-32 w-full rounded-control" />
                </div>
              }
            >
              <div class="divide-y divide-line">
                <Field class={row}>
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
                  <p id="username-help" class="mt-1.5 break-all text-small text-mute">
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
                      <p class="mt-1 text-small text-mute">
                        You can rename again on {formatShortDate(at())}.
                      </p>
                    )}
                  </Show>
                </Field>

                <div class={`${row} space-y-4`}>
                  <Switch
                    label="Public profile"
                    description={publicDescription()}
                    checked={profile()?.isPublic === true}
                    disabled={currentName() === null}
                    onCheckedChange={(checked) =>
                      void patch({ isPublic: checked })
                    }
                  />
                  <Switch
                    label="Show my avatar"
                    description="Shown next to your name."
                    checked={profile()?.showAvatar === true}
                    onCheckedChange={(checked) =>
                      void patch({ showAvatar: checked })
                    }
                  />
                </div>

                <div class={row}>
                  <h4 class="text-small font-semibold uppercase tracking-[0.06em] text-mute">
                    What it shows
                  </h4>
                  <div class="mt-3 space-y-4">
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
                    <div class="flex flex-wrap items-center justify-between gap-3">
                      <p class="text-body font-semibold text-ink">Period</p>
                      <Segmented
                        options={periodOptions}
                        value={profile()?.period ?? "30d"}
                        onValueChange={(value) => void patch({ period: value })}
                        label="Period shown on your public page"
                        class="w-full sm:w-auto"
                      />
                    </div>
                  </div>
                </div>

                <div class={`${row} space-y-3`}>
                  <PublicCardPreview
                    displayName={displayName() || (account()?.displayName ?? "")}
                    username={currentName()}
                    profile={profile()}
                    insights={insights()}
                    avatarUrl={account()?.avatarUrl ?? null}
                  />
                  <div class="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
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
                      class="border-ink bg-ink text-white hover:bg-ink/90 disabled:hover:bg-ink"
                      heading="Share your profile"
                      url={shareUrl()}
                      title={`${displayName() || (account()?.displayName ?? "Spotistats")} on Spotistats`}
                      downloadUrl="/api/me/card.png"
                      downloadName={`spotistats-${currentName() ?? "card"}.png`}
                    />
                  </div>
                </div>
              </div>
            </Show>
          </Card>
        </Show>
      </Show>
    </div>
  );
}