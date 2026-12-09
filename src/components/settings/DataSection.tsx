import { useNavigate } from "@solidjs/router";
import { createSignal, onSettled, Show } from "solid-js";

import type { ProfileView } from "~/api";
import { resetAnalytics } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { downloadPlays } from "~/client/library";
import { useSession } from "~/client/session";
import { accountConfirmMatches } from "~/lib/settings";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Skeleton } from "~/ui/Skeleton";
import { toast } from "~/ui/Toast";

const retention = [
  ["Backups you download", "24 hours, then deleted"],
  ["Files you upload", "7 days, then deleted"],
  ["Plays from a disconnected service", "Kept unless you choose to delete them"],
  ["Deleted accounts", "Removed within 24 hours"],
] as const;

function DownloadIcon() {
  return (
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
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  );
}

/**
 * Data and deletion (T33): export every play, delete the account, and the
 * retention table that explains what happens to each kind of data.
 */
export function DataSection() {
  const session = useSession();
  const navigate = useNavigate();

  const [profile, setProfile] = createSignal<ProfileView | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [confirm, setConfirm] = createSignal("");
  const [exporting, setExporting] = createSignal<"json" | "csv" | null>(null);
  const [deleting, setDeleting] = createSignal(false);

  const load = async () => {
    setError(null);

    try {
      setProfile(await api.profile());
    } catch (cause) {
      setError(apiFailureMessage(cause));
    }
  };

  onSettled(() => {
    void load();
  });

  const exportPlays = async (format: "json" | "csv") => {
    if (exporting() !== null) return;

    setExporting(format);

    try {
      // The Library's download names the file for the day, so two exports do
      // not overwrite each other in the browser's downloads folder.
      await downloadPlays(format);

      toast("Export ready", {
        description: `Your ${format.toUpperCase()} download has started.`,
      });
    } catch (cause) {
      toast("Couldn't prepare your export", {
        description: apiFailureMessage(cause),
      });
    } finally {
      setExporting(null);
    }
  };

  const username = () => profile()?.username ?? null;

  // "delete" is always enough, so a failed profile read cannot take away the
  // way out; when the username is known, it is accepted too.
  const matches = () => accountConfirmMatches(confirm(), username());

  const deleteAccount = async () => {
    if (!matches() || deleting()) return;

    setDeleting(true);

    try {
      await api.deleteAccount(confirm());
      resetAnalytics();
      session.clear();
      toast("Your account is deleted", {
        description: "Your history and connections are gone.",
      });
      navigate("/", { replace: true });
    } catch (cause) {
      toast("Couldn't delete your account", {
        description: apiFailureMessage(cause),
      });
      setDeleting(false);
    }
  };

  return (
    <Show
      when={profile() !== null || error() !== null}
      fallback={
        <div class="space-y-gap" aria-busy="true">
          <Skeleton class="h-40 rounded-tile" />
          <Skeleton class="h-72 rounded-tile" />
        </div>
      }
    >
      <div class="space-y-gap">
        {/* One read feeds both the export and the delete check, so its
            failure is stated once, above everything it affects. */}
        <Show when={error()}>
          {(message) => (
            <Alert tone="danger" title="Couldn't read your profile">
              <p>{message()}</p>
              <Button
                variant="secondary"
                size="sm"
                class="mt-3"
                onClick={() => void load()}
              >
                Retry
              </Button>
            </Alert>
          )}
        </Show>

        <Card title="Export your plays">
          <p class="text-body text-mute">
            Every play you have, with the track, artist, service and timestamp.
            No expiry, no email needed.
          </p>
          <div class="mt-4 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              loading={exporting() === "json"}
              disabled={exporting() !== null}
              onClick={() => void exportPlays("json")}
            >
              <DownloadIcon />
              Download JSON
            </Button>
            <Button
              variant="secondary"
              loading={exporting() === "csv"}
              disabled={exporting() !== null}
              onClick={() => void exportPlays("csv")}
            >
              <DownloadIcon />
              Download CSV
            </Button>
          </div>
        </Card>

        <Card title="Delete account">
          <p class="max-w-[72ch] text-body text-mute">
            This deletes your account, your plays, your playlists and your
            public page immediately. Your username is freed after 30 days.
            Nothing can be restored.
          </p>

          <Show when={error() !== null && profile() === null}>
            <p class="mt-3 text-small text-mute">
              We couldn't load your username to check against, so type{" "}
              <span class="font-mono">delete</span> to confirm.
            </p>
          </Show>

          <Show
            when={profile() !== null || error() !== null}
            fallback={
              <div class="mt-4">
                <Skeleton class="h-11 w-80 max-w-full" />
              </div>
            }
          >
            <div class="mt-4">
              <label
                for="delete-confirm"
                class="block text-small font-medium text-ink"
              >
                {username() === null
                  ? "Type delete to confirm"
                  : "Type your username or delete to confirm"}
              </label>
              <input
                id="delete-confirm"
                type="text"
                value={confirm()}
                onInput={(event) => setConfirm(event.currentTarget.value)}
                placeholder={
                  username() === null
                    ? "Type delete"
                    : `Type ${username()}, or delete`
                }
                autocomplete="off"
                spellcheck={false}
                class="mt-2 h-11 w-full max-w-80 rounded-control border border-line bg-surface px-3 text-body text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
              />
            </div>
          </Show>

          <div class="mt-4 flex flex-wrap items-center gap-3">
            <Button
              variant="danger"
              disabled={!matches()}
              loading={deleting()}
              onClick={() => void deleteAccount()}
            >
              Delete my account
            </Button>
            <p class="text-small text-mute">
              {matches()
                ? "This is immediate and cannot be undone."
                : "Available once the name matches."}
            </p>
          </div>
        </Card>

        <Card title="What we keep, and for how long">
          <dl class="divide-y divide-line">
            {retention.map(([label, value]) => (
              <div class="flex flex-wrap items-baseline justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                <dt class="text-body text-mute">{label}</dt>
                <dd class="text-body text-ink">{value}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>
    </Show>
  );
}
