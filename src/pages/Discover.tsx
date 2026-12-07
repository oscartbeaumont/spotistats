import { confirm } from "@ui-sdk/solid/alert-dialog";
import { Field, FieldLabel } from "@ui-sdk/solid/field";
import { Input } from "@ui-sdk/solid/input";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select";
import { createSignal, For, onSettled, Show } from "solid-js";

import { createLoginUrl } from "~/client/auth";
import {
  clearDiscoveryDraft,
  discoveryError,
  generateDiscovery,
  readDiscoveryDraft,
  saveDiscoveryPlaylist,
  writeDiscoveryDraft,
  type DiscoveryDraft,
} from "~/client/discovery";
import { discoveryEnabled } from "~/client/features";
import { getProfile, runSpotify } from "~/client/spotify";
import { authStore } from "~/client/storage";
import { CoverImage } from "~/components/CoverImage";
import { PageHeader } from "~/components/PageHeader";
import type { DiscoveryMode, Mood } from "~/lib/discovery";
import { externalHref } from "~/lib/url";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import NotFoundPage from "./NotFound";

const modeOptions: Array<{ value: DiscoveryMode; label: string }> = [
  { value: "new", label: "New to your history" },
  { value: "rediscover", label: "Rediscover" },
  { value: "blend", label: "Blend" },
];

const moodOptions: Array<{ value: Mood; label: string }> = [
  { value: "any", label: "Any mood" },
  { value: "chill", label: "Chill — lower energy" },
  { value: "focus", label: "Focus — instrumental" },
  { value: "workout", label: "Workout — energetic, faster" },
  { value: "upbeat", label: "Upbeat — brighter, energetic" },
];

/**
 * The route stays registered, but the flag decides whether the feature exists
 * for this person.
 */
export default function DiscoverPage() {
  return (
    <Show when={discoveryEnabled()} fallback={<NotFoundPage />}>
      <Discover />
    </Show>
  );
}

const hasPermission = () => {
  const session = authStore();

  return (
    session.status === "authenticated" &&
    session.scopes?.includes("playlist-modify-private")
  );
};

async function confirmDiscard(stage: DiscoveryDraft["stage"]) {
  if (stage === "creating") {
    return confirm({
      title: "Discard this saved attempt?",
      description:
        "Spotify may already have created your playlist. Check Spotify first. Discard this attempt and generate another selection?",
      confirmLabel: "Discard and generate",
    });
  }

  if (stage === "filling") {
    return confirm({
      title: "Discard this saved attempt?",
      description:
        "Your Spotify playlist exists but may be incomplete. Discard it instead of retrying it?",
      confirmLabel: "Discard",
    });
  }

  return true;
}

function Discover() {
  const [mode, setMode] = createSignal<DiscoveryMode>("blend");
  const [mood, setMood] = createSignal<Mood>("any");
  const [draft, setDraft] = createSignal<DiscoveryDraft | null>(null);
  const [busy, setBusy] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [storageWarning, setStorageWarning] = createSignal<string | null>(null);

  const editable = () => draft()?.stage === "review" && !busy();

  // The selection lives in memory first; storage only makes it survive a
  // reload. A blocked write warns without discarding what was generated.
  const persist = (next: DiscoveryDraft) => {
    setDraft(next);

    try {
      writeDiscoveryDraft(next);
      setStorageWarning(null);
    } catch {
      setStorageWarning(
        "Your selection couldn't be saved in this tab, so it will be lost if you reload.",
      );
    }
  };

  onSettled(() => {
    void (async () => {
      try {
        const previous = readDiscoveryDraft();

        if (previous) {
          const session = authStore();
          const profile = await runSpotify(getProfile());
          const current = authStore();

          if (
            session.status !== "authenticated" ||
            current.status !== "authenticated" ||
            session.accessToken !== current.accessToken
          ) {
            return;
          }

          if (profile.id === previous.ownerId) setDraft(previous);
          else clearDiscoveryDraft();
        }
      } catch (cause) {
        setError(discoveryError(cause));
      } finally {
        setBusy(false);
      }
    })();
  });

  const generate = async () => {
    if (busy()) return;

    const stage = draft()?.stage;

    if (stage && !(await confirmDiscard(stage))) return;

    setBusy(true);
    setError(null);

    try {
      const result = await generateDiscovery(mode(), mood());
      persist({
        ...result,
        name: `Spotistats — ${mood() === "any" ? mode() : mood()}`,
        playlist: null,
        stage: "review",
      });
    } catch (cause) {
      setError(discoveryError(cause));
    } finally {
      setBusy(false);
    }
  };

  const authorize = async () => {
    if (busy()) return;
    setBusy(true);
    setError(null);

    try {
      const current = draft();

      if (current) {
        try {
          writeDiscoveryDraft(current);
          setStorageWarning(null);
        } catch {
          setStorageWarning(
            "Your selection couldn't be saved in this tab, so it will be lost if you reload.",
          );

          const proceed = await confirm({
            title: "Continue to Spotify?",
            description:
              "Your selection couldn't be saved in this tab, so it will be lost if you reload. Continue anyway?",
            confirmLabel: "Continue",
          });

          if (!proceed) {
            setBusy(false);
            return;
          }
        }
      }

      window.location.href = await createLoginUrl(window.location.origin, true);
    } catch (cause) {
      setError(discoveryError(cause));
      setBusy(false);
    }
  };

  const save = async () => {
    const current = draft();

    if (!current || busy()) return;
    setBusy(true);
    setError(null);

    try {
      await saveDiscoveryPlaylist(current, setDraft);
    } catch (cause) {
      setError(discoveryError(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="page app-main">
      <PageHeader title="Discover" eyebrow="Find your next favourite" />
      <p class="prose mb-8 max-w-3xl">
        New finds, old favourites, or a blend of both. Spotify supplies the
        music; Spotistats selects up to 30 tracks, with at most three per
        primary artist. Nothing is saved to Spotify until you review the list
        and confirm.
      </p>

      <section
        aria-label="Discovery options"
        class="card mb-8 grid gap-5 md:grid-cols-[1fr_1fr_auto] md:items-end"
      >
        <Field>
          <FieldLabel>Selection</FieldLabel>
          <Select<DiscoveryMode>
            items={modeOptions}
            value={mode()}
            onValueChange={(value) => {
              if (value !== null) setMode(value);
            }}
            disabled={busy()}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
        <Field>
          <FieldLabel>Mood / activity</FieldLabel>
          <Select<Mood>
            items={moodOptions}
            value={mood()}
            onValueChange={(value) => {
              if (value !== null) setMood(value);
            }}
            disabled={busy()}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent />
          </Select>
        </Field>
        <Button
          variant="primary"
          disabled={busy()}
          onClick={() => void generate()}
        >
          {busy() ? "Working…" : "Generate selection"}
        </Button>
      </section>

      <div class="prose mb-8 max-w-3xl space-y-2 text-xs">
        <p>
          “New” excludes your recorded history and liked songs, not every song
          you have ever heard or every playlist you follow.
        </p>
        <p>
          Rediscovery uses tracks played at least twice, absent for 90 days.{" "}
          <a class="font-bold underline" href="/account">
            Connect listening stats
          </a>{" "}
          to build that history.
        </p>
        <p>
          Moods use Spotify musical attributes, not inferred emotions.
          Restricted recommendation or audio-feature access is reported rather
          than replaced with guessed results. No data is sent to an AI model.
        </p>
      </div>

      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" class="mb-6">
            {message()}
          </Alert>
        )}
      </Show>
      <Show when={storageWarning()}>
        {(message) => (
          <Alert tone="warn" class="mb-6" role="status">
            {message()}
          </Alert>
        )}
      </Show>

      <Show when={draft()}>
        {(value) => (
          <section aria-label="Review selection" class="space-y-5">
            <div class="flex flex-wrap items-center justify-between gap-4 border-b-4 border-[var(--ink)] pb-4">
              <h2 class="min-w-0 text-2xl font-black uppercase tracking-tight [overflow-wrap:anywhere]">
                Your selection — {value().tracks.length}{" "}
                {value().tracks.length === 1 ? "track" : "tracks"}
              </h2>
              <span class="meta">Music supplied by Spotify</span>
            </div>

            <Show when={value().tracks.length === 0}>
              <Alert tone="info" role="status">
                No matching tracks. Try another mood or selection. Rediscovery
                needs repeated listens older than 90 days; we do not fill gaps
                with unrelated songs.
              </Alert>
            </Show>

            <For each={value().tracks}>
              {(track, index) => (
                <div class="flex flex-wrap items-center gap-4 border-b-[3px] border-[var(--ink)] py-3">
                  <span class="w-[1.5em] shrink-0 text-sm font-black">
                    {index() + 1}
                  </span>
                  <CoverImage
                    class="h-12 w-12 shrink-0 border-2 border-[var(--ink)] object-cover"
                    src={track.imageUrl}
                    alt=""
                  />
                  <div class="min-w-0 grow basis-[12rem] [overflow-wrap:anywhere]">
                    <a
                      class="block truncate text-sm font-black uppercase underline"
                      href={externalHref(track.externalUrl) ?? "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {track.name}
                    </a>
                    <p class="truncate text-xs leading-6">{track.artistNames}</p>
                    <p class="text-xs leading-6 text-[var(--ink-muted)]">
                      {track.reason}
                    </p>
                  </div>
                  <Show when={editable()}>
                    <Button
                      variant="ghost"
                      class="btn-sm ml-auto shrink-0"
                      aria-label={`Remove ${track.name}`}
                      onClick={() => {
                        persist({
                          ...value(),
                          tracks: value().tracks.filter(
                            (item) => item.id !== track.id,
                          ),
                        });
                      }}
                    >
                      Remove
                    </Button>
                  </Show>
                </div>
              )}
            </For>

            <Show when={value().tracks.length > 0}>
              <Field class="max-w-xl">
                <FieldLabel>Playlist name</FieldLabel>
                <Input
                  maxlength={100}
                  value={value().name}
                  disabled={!editable()}
                  onValueChange={(name) => {
                    persist({ ...value(), name });
                  }}
                />
              </Field>

              <Show when={!hasPermission()}>
                <p class="prose max-w-xl">
                  Saving needs your permission to create private Spotify
                  playlists. Your selection stays in this tab while you
                  reconnect.
                </p>
                <Button disabled={busy()} onClick={() => void authorize()}>
                  Allow private playlists
                </Button>
              </Show>

              <Show
                when={
                  hasPermission() &&
                  (value().stage === "review" || value().stage === "filling")
                }
              >
                <Button
                  variant="primary"
                  disabled={busy() || !value().name.trim()}
                  onClick={() => void save()}
                >
                  {busy()
                    ? "Saving…"
                    : value().playlist
                      ? "Retry saving tracks"
                      : "Create private Spotify playlist"}
                </Button>
              </Show>
            </Show>

            <Show when={value().stage === "creating"}>
              <Alert tone="warn" role="status">
                Spotify may have created this playlist, but we do not have its
                ID. Check your Spotify playlists before generating another
                selection. We will not repeat creation automatically.
              </Alert>
            </Show>

            <Show when={value().playlist}>
              {(playlist) => (
                <Alert tone="info" role="status">
                  {value().stage === "saved"
                    ? "Playlist saved. "
                    : "Playlist created; track saving is not confirmed. Retry to replace its tracks without duplicates. "}
                  <a
                    class="font-black underline"
                    href={externalHref(playlist().external_urls.spotify) ?? "#"}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open in Spotify ↗
                  </a>
                </Alert>
              )}
            </Show>
          </section>
        )}
      </Show>
    </main>
  );
}
