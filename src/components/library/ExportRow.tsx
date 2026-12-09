import { createSignal, Show } from "solid-js";

import { apiFailureMessage } from "~/client/api";
import { downloadPlays } from "~/client/library";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

import { HistoryRow } from "./HistoryRow";

/**
 * Every play, as JSON or CSV (T07's export, moved to the Library).
 *
 * The file comes from the account's UserStore, so it is the merged history
 * across every source rather than one service's table. It is a normal browser
 * download: nothing is kept on the server after the response.
 */
export function ExportRow() {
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
    <HistoryRow
      title="Export plays"
      description="Every play from every source, as a file."
      action={
        <>
          <Button
            variant="secondary"
            loading={busy() === "json"}
            disabled={busy() !== null}
            onClick={() => void download("json")}
          >
            JSON
          </Button>
          <Button
            variant="secondary"
            loading={busy() === "csv"}
            disabled={busy() !== null}
            onClick={() => void download("csv")}
          >
            CSV
          </Button>
        </>
      }
    >
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" class="mt-3">
            {message()}
          </Alert>
        )}
      </Show>
    </HistoryRow>
  );
}
