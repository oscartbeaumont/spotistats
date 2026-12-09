import { createSignal } from "solid-js";

import { apiFailureMessage } from "~/client/api";
import { downloadPlays } from "~/client/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

/**
 * Every play, as JSON or CSV (T07's export, moved to the Library).
 *
 * The file comes from the account's UserStore, so it is the merged history
 * across every source rather than one service's table. It is a normal browser
 * download: nothing is kept on the server after the response.
 */
export function ExportCard() {
  const [busy, setBusy] = createSignal<"json" | "csv" | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const download = async (kind: "json" | "csv") => {
    setBusy(kind);
    setError(null);

    try {
      await downloadPlays(kind);
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section class="min-w-0 rounded-tile bg-surface p-pad">
      <h2 class="text-card-title font-semibold text-ink">Export your plays</h2>
      <p class="mt-2 text-body text-mute">
        Every play, as JSON or CSV. Yours to keep, no expiry.
      </p>

      <div class="mt-4 flex gap-2">
        <Button
          variant="secondary"
          class="flex-1"
          loading={busy() === "json"}
          disabled={busy() !== null}
          onClick={() => void download("json")}
        >
          JSON
        </Button>
        <Button
          variant="secondary"
          class="flex-1"
          loading={busy() === "csv"}
          disabled={busy() !== null}
          onClick={() => void download("csv")}
        >
          CSV
        </Button>
      </div>

      {error() !== null && (
        <Alert tone="danger" class="mt-3">
          {error()}
        </Alert>
      )}
    </section>
  );
}