import { useNavigate } from "@solidjs/router";
import { createSignal, onSettled, Show } from "solid-js";

import type { ProfileView } from "~/api";
import { resetAnalytics } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import { accountConfirmMatches } from "~/lib/settings";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { toast } from "~/ui/Toast";

/**
 * Data and deletion (T33): clear the listening history, or close the account.
 *
 * Both actions are confirmed in a dialog. Deleting the account needs the
 * username or the word "delete" typed, so a stray Enter cannot remove it; the
 * server checks the same confirmation again.
 */
export function DataSection() {
  const session = useSession();
  const navigate = useNavigate();

  const [profile, setProfile] = createSignal<ProfileView | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);

  const [deleteOpen, setDeleteOpen] = createSignal(false);
  const [confirm, setConfirm] = createSignal("");
  const [deleting, setDeleting] = createSignal(false);

  const [clearOpen, setClearOpen] = createSignal(false);
  const [clearing, setClearing] = createSignal(false);

  const load = async () => {
    setLoading(true);
    setError(null);

    try {
      setProfile(await api.profile());
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setLoading(false);
    }
  };

  onSettled(() => {
    void load();
  });

  const username = () => profile()?.username ?? null;

  // "delete" is always enough, so a failed profile read cannot take away the
  // way out; when the username is known, it is accepted too.
  const matches = () => accountConfirmMatches(confirm(), username());

  const openDelete = () => {
    setConfirm("");
    setDeleteOpen(true);
  };

  const deleteAccount = async () => {
    if (!matches() || deleting()) return;

    // Close first: the account is about to disappear, and leaving a dialog
    // open over a page that is navigating away is the wrong last frame.
    setDeleteOpen(false);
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
      setConfirm("");
      setDeleting(false);
    }
  };

  const clearHistory = async () => {
    if (clearing()) return;

    setClearOpen(false);
    setClearing(true);

    try {
      await api.clearHistory();
      toast("Listening history cleared", {
        description:
          "Your account and connections are unchanged. New plays will appear as they sync.",
      });
    } catch (cause) {
      toast("Couldn't clear your listening history", {
        description: apiFailureMessage(cause),
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <Card>
      <div class="divide-y divide-line">
        <div class="flex flex-col gap-4 pb-5 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-8">
          <div class="min-w-0">
            <h3 class="text-body font-semibold text-ink">
              Clear listening history
            </h3>
            <p class="mt-1 max-w-[52ch] text-small text-mute">
              Removes every stored play. Your account and connections stay, so
              new plays keep syncing.
            </p>
          </div>
          <Button
            variant="danger"
            class="w-full shrink-0 sm:w-auto sm:min-w-[9.5rem]"
            onClick={() => setClearOpen(true)}
          >
            Clear history
          </Button>
        </div>

        <div class="flex flex-col gap-4 pt-5 sm:grid sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-8">
          <div class="min-w-0">
            <h3 class="text-body font-semibold text-ink">Delete account</h3>
            <p class="mt-1 max-w-[52ch] text-small text-mute">
              Deletes your account, plays, playlists, public page and
              connections. Copies are removed within 24 hours, and your
              username is held for 30 days. This can't be undone.
            </p>
            <Show
              when={error()}
              fallback={
                <Show when={loading()}>
                  <p class="mt-1 text-small text-mute" role="status">
                    Loading your username…
                  </p>
                </Show>
              }
            >
              {(message) => (
                <p class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-mute">
                  <span>
                    We couldn't load your username ({message()}). Type{" "}
                    <span class="font-mono">delete</span> to confirm instead.
                  </span>
                  <button
                    type="button"
                    class="border-0 bg-transparent p-0 text-small font-semibold text-cobalt underline underline-offset-4"
                    onClick={() => void load()}
                  >
                    Retry
                  </button>
                </p>
              )}
            </Show>
          </div>
          <Button
            variant="danger"
            class="w-full shrink-0 sm:w-auto sm:min-w-[9.5rem]"
            onClick={openDelete}
          >
            Delete account
          </Button>
        </div>
      </div>

      <Dialog
        open={clearOpen()}
        onOpenChange={(open) => setClearOpen(open)}
      >
        <DialogContent
          title="Clear all listening history?"
          description="Every play we have stored for your account will be deleted. Your account and connections stay, so syncing carries on. Charts stay empty until new plays arrive."
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => setClearOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={clearing()}
                onClick={() => void clearHistory()}
              >
                Clear history
              </Button>
            </>
          }
        >
          <p class="text-body text-mute">
            This can't be undone. To keep a copy, export your plays from
            Library first.
          </p>
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteOpen()}
        onOpenChange={(open) => {
          setDeleteOpen(open);

          if (!open) setConfirm("");
        }}
      >
        <DialogContent
          title="Delete your account?"
          description="Your account, plays, playlists, public page and connections will be deleted. Deletion starts as soon as you confirm, and any remaining copies are removed within 24 hours. Your username is held for 30 days. This can't be undone."
          initialFocus="#delete-account-confirm"
          footer={
            <>
              <Button
                variant="secondary"
                onClick={() => setDeleteOpen(false)}
              >
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={!matches()}
                loading={deleting()}
                onClick={() => void deleteAccount()}
              >
                Delete account
              </Button>
            </>
          }
        >
          <label
            for="delete-account-confirm"
            class="block text-small font-medium text-ink"
          >
            {username() === null
              ? "Type delete to confirm"
              : "Type your username or delete to confirm"}
          </label>
          <input
            id="delete-account-confirm"
            type="text"
            value={confirm()}
            onInput={(event) => setConfirm(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void deleteAccount();
              }
            }}
            placeholder={
              username() === null
                ? "delete"
                : `${username()}, or delete`
            }
            autocomplete="off"
            spellcheck={false}
            class="mt-2 h-11 w-full rounded-control border border-line bg-surface px-3 text-body text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cobalt"
          />
          <p class="mt-2 text-small text-mute">
            {matches()
              ? "Deletion starts as soon as you confirm. This can't be undone."
              : "The button unlocks once what you type matches."}
          </p>
        </DialogContent>
      </Dialog>
    </Card>
  );
}