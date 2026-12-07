import { useLocation, useNavigate } from "@solidjs/router";
import { confirm } from "@ui-sdk/solid/alert-dialog";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/solid/field";
import { Switch, SwitchThumb } from "@ui-sdk/solid/switch";
import {
  action,
  createEffect,
  createMemo,
  createSignal,
  Loading,
  onSettled,
  refresh,
  Show,
  untrack,
} from "solid-js";

import { accountApi, apiFailureMessage } from "~/client/api";
import { capture } from "~/client/analytics";
import { PageHeader } from "~/components/PageHeader";
import { authorizationNeedsReconnect } from "~/lib/authorization";
import { downloadTextFile } from "~/lib/download";
import { formatDate } from "~/lib/format";
import { createShortcut } from "~/lib/shortcut";
import { type StatsOutcome, statsOutcome } from "~/lib/statsOutcome";
import { UpstreamError, type TrackingStatus } from "~/api";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";

/** Fixed reason codes the worker puts on a failed stats handshake. */
const statsFailureMessages = new Map<string, string>([
  ["spotify_denied", "Spotify did not grant access."],
  ["spotify_unavailable", "Spotify was unavailable during the handshake."],
  ["spotify_rejected", "Spotify rejected the authorization request."],
  ["spotify_credentials", "Spotify rejected the app's credentials."],
  ["missing_code", "Spotify did not return an authorization code."],
  ["missing_state", "The Spotify handshake was missing its state."],
  ["invalid_state", "The Spotify handshake expired or was invalid."],
  ["internal_error", "The Spotify handshake failed on the server."],
]);

/** The one-shot outcome banners and the last action failure. */
function AccountNotices(props: {
  statsEnabled: boolean;
  statsDenied: boolean;
  statsDisabled: boolean;
  refreshError: string | null;
  onRetryRefresh: () => void;
  actionError: string | null;
}) {
  return (
    <div class="mb-6 space-y-4 empty:mb-0">
      <Show when={props.statsEnabled}>
        <Alert tone="success" role="status">
          Listening stats connected. Your recent plays will sync shortly.
        </Alert>
      </Show>

      <Show when={props.statsDenied}>
        <Alert tone="warn" role="status">
          Spotify did not grant access, so listening stats were not connected.
          If you cancelled the prompt, nothing changed; connect again whenever
          you are ready.
        </Alert>
      </Show>

      <Show when={props.statsDisabled}>
        <Alert tone="success" role="status">
          Listening stats disabled.
        </Alert>
      </Show>

      <Show when={props.refreshError}>
        {(value) => (
          <Alert
            tone="warn"
            title="Stats were disabled, but the page couldn't refresh"
            role="status"
          >
            <p>{value()}</p>
            <Button
              variant="outline"
              class="btn-sm justify-self-start"
              onClick={props.onRetryRefresh}
            >
              Retry
            </Button>
          </Alert>
        )}
      </Show>

      <Show when={props.actionError}>
        {(value) => (
          <Alert tone="danger" title="Action failed">
            <p class="break-words">{value()}</p>
          </Alert>
        )}
      </Show>
    </div>
  );
}

/** The consent dates and count shown while stats are enabled. */
function StatsSummary(props: { status: TrackingStatus }) {
  return (
    <>
      <Show
        when={authorizationNeedsReconnect(props.status.consentedAt, Date.now())}
      >
        <Alert tone="warn" title="Spotify authorization expiring" class="mb-6">
          <p>
            Spotify logins last six months. Reconnect before{" "}
            {formatDate(props.status.authorizationExpiresAt)} to keep syncing
            without a gap.
          </p>
          <a href="/account/stats/login" class="btn btn-solid justify-self-start">
            Reconnect Spotify Stats →
          </a>
        </Alert>
      </Show>
      <dl class="meta mb-4 grid gap-2">
        <div class="flex items-baseline justify-between gap-3">
          <dt>Consented</dt>
          <dd class="text-right font-black text-[var(--ink)]">
            {formatDate(props.status.consentedAt)}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt>Last sync</dt>
          <dd class="text-right font-black text-[var(--ink)]">
            {formatDate(props.status.lastSuccessAt)}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt>Newest listen</dt>
          <dd class="text-right font-black text-[var(--ink)]">
            {formatDate(props.status.lastPlayedAtMs)}
          </dd>
        </div>
        <div class="flex items-baseline justify-between gap-3">
          <dt>Listens tracked</dt>
          <dd class="text-right font-black text-[var(--ink)]">
            {props.status.listenCount.toLocaleString()}
          </dd>
        </div>
      </dl>
      <p class="meta mb-6">
        Stats sync pauses automatically after 6 months without opening the
        dashboard.
      </p>
    </>
  );
}

/** One switch for the whole listening-stats setting. */
function StatsToggle(props: {
  status: TrackingStatus;
  disabling: boolean;
  onDisable: () => void;
}) {
  return (
    <Field class="mt-6 border-t-[3px] border-[var(--ink)] pt-5">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <FieldLabel class="text-sm font-black uppercase tracking-tight">
            Sync listening stats
          </FieldLabel>
          <FieldDescription class="meta">
            Stored on the server so your history outlives Spotify's window.
          </FieldDescription>
        </div>
        <Switch
          checked={props.status.enabled}
          disabled={props.disabling}
          onCheckedChange={(checked) => {
            if (checked) {
              window.location.href = "/account/stats/login";
              return;
            }

            props.onDisable();
          }}
        >
          <SwitchThumb />
        </Switch>
      </div>
    </Field>
  );
}

/** The listening-stats card: state, dates, errors and the action. */
function ListeningStatsCard(props: {
  status: TrackingStatus;
  disabling: boolean;
  onDisable: () => void;
}) {
  return (
    <div class="card min-w-0">
      <div class="eyebrow mb-3">Listening stats</div>
      <h2 class="text-display mb-4 font-black uppercase leading-none tracking-tighter">
        {props.status.enabled ? "Enabled" : "Disabled"}
      </h2>
      <p class="prose mb-6 max-w-xl">
        When enabled, Spotistats securely stores your recently played Spotify
        tracks so your listening stats can build over time.
      </p>
      <Show
        when={props.status.enabled}
        fallback={
          <Alert tone="warn" title="Listening stats are disabled">
            Connect Spotify stats to sync recent listens and build your
            dashboard over time.
          </Alert>
        }
      >
        <StatsSummary status={props.status} />
      </Show>
      <Show when={props.status.lastError}>
        {(error) => (
          <Alert tone="danger" title="Last sync failed" class="mb-6">
            <pre class="overflow-auto whitespace-pre-wrap break-words text-xs">
              {error()}
            </pre>
          </Alert>
        )}
      </Show>
      <StatsToggle
        status={props.status}
        disabling={props.disabling}
        onDisable={props.onDisable}
      />
      <p class="meta mt-3">Toggle shortcut: Shift+D</p>
    </div>
  );
}

/** The JSON/CSV export card. */
function ExportDataCard(props: {
  exporting: "json" | "csv" | null;
  onExport: (format: "json" | "csv") => void;
}) {
  return (
    <div class="card card-muted min-w-0">
      <div class="eyebrow mb-3">Export your data</div>
      <h2 class="mb-3 text-2xl font-black uppercase leading-none tracking-tighter">
        Your plays, portable
      </h2>
      <p class="prose mb-5 max-w-xl">
        Download every listen Spotistats has stored for this account: track,
        artists, album, context and timestamp. Exporting does not stop sync or
        change what is stored.
      </p>
      <div class="flex flex-wrap gap-3">
        <Button
          disabled={props.exporting !== null}
          onClick={() => props.onExport("json")}
        >
          {props.exporting === "json" ? "Preparing_" : "Download JSON ↓"}
        </Button>
        <Button
          variant="primary"
          disabled={props.exporting !== null}
          onClick={() => props.onExport("csv")}
        >
          {props.exporting === "csv" ? "Preparing_" : "Download CSV ↓"}
        </Button>
      </div>
    </div>
  );
}

/** The permanent-delete card. */
function DangerZoneCard(props: { deleting: boolean; onDelete: () => void }) {
  return (
    <div class="card card-danger min-w-0">
      <div class="eyebrow mb-3 text-[var(--danger)]">Danger zone</div>
      <p class="prose mb-5 max-w-xl">
        Delete all account data stored by Spotistats for this Spotify account.
        This also stops stats sync.
      </p>
      <Button variant="danger" disabled={props.deleting} onClick={props.onDelete}>
        {props.deleting ? "Deleting_" : "Delete site data"}
      </Button>
    </div>
  );
}

/** The disable, delete and export actions, with their in-flight flags. */
function createAccountActions(
  queryStatus: () => TrackingStatus,
  refreshStats: () => Promise<TrackingStatus>,
) {
  const [disabling, setDisabling] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [exporting, setExporting] = createSignal<"json" | "csv" | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [statsDisabled, setStatsDisabled] = createSignal(false);
  const [refreshError, setRefreshError] = createSignal<string | null>(null);

  // The mutation response is already the new status. Show it until a read
  // succeeds, so a failed follow-up refresh cannot roll the card back.
  const [override, setOverride] = createSignal<TrackingStatus | null>(null);
  const status = () => override() ?? queryStatus();

  const runDisable = action(function* () {
    yield accountApi.disable().then((next) => setOverride(next));
  });

  const runDelete = action(function* () {
    yield accountApi.deleteData().then((next) => setOverride(next));
  });

  const refreshStatus = async () => {
    try {
      await refreshStats();
      setOverride(null);
      setRefreshError(null);
    } catch (error) {
      setRefreshError(apiFailureMessage(error));
    }
  };

  const disableStats = async () => {
    if (disabling() || !status().enabled) return;
    setDisabling(true);
    setActionError(null);
    setRefreshError(null);

    try {
      await runDisable();
      setStatsDisabled(true);
      capture("stats_sync_disabled", {});
    } catch (error) {
      setActionError(apiFailureMessage(error));
      return;
    } finally {
      setDisabling(false);
    }

    await refreshStatus();
  };

  const deleteAccountData = async () => {
    if (deleting()) return;

    const agreed = await confirm({
      title: "Delete all site data?",
      description:
        "Every listen Spotistats stores for this Spotify account is deleted, and stats sync stops. This cannot be undone.",
      confirmLabel: "Delete everything",
    });

    if (!agreed) return;

    setDeleting(true);
    setActionError(null);
    setRefreshError(null);

    try {
      await runDelete();

      try {
        sessionStorage.removeItem("spotistats-discovery-draft");
      } catch {
        // Storage may be blocked.
      }

      capture("account_data_deleted", {});
    } catch (error) {
      setActionError(apiFailureMessage(error));
      return;
    } finally {
      setDeleting(false);
    }

    await refreshStatus();
  };

  const exportListeningData = async (format: "json" | "csv") => {
    if (exporting()) return;
    setExporting(format);
    setActionError(null);

    try {
      if (format === "json") {
        const data = await accountApi.exportJson();
        downloadTextFile(
          "spotistats-listening-data.json",
          JSON.stringify(data, null, 2),
          "application/json",
        );
      } else {
        const csv = await accountApi.exportCsv();
        downloadTextFile("spotistats-listening-data.csv", csv);
      }

      capture("listening_data_exported", { format });
    } catch (error) {
      setActionError(apiFailureMessage(error));
    } finally {
      setExporting(null);
    }
  };

  return {
    status,
    disabling,
    deleting,
    exporting,
    statsDisabled,
    refreshError,
    retryRefresh: refreshStatus,
    actionError,
    disableStats,
    deleteAccountData,
    exportListeningData,
  };
}

/** Clears a failed handshake's query and throws what the boundary reports. */
function failOnStatsHandshake(result: StatsOutcome | null): void {
  if (typeof window === "undefined" || result?.kind !== "failed") return;

  window.history.replaceState(null, "", window.location.pathname || "/account");
  capture("stats_sync_failed", { reason: result.reason });

  const explanation = result.reason
    ? statsFailureMessages.get(result.reason)
    : undefined;

  const text = `Connecting Spotify listening stats did not complete.${
    explanation ? ` ${explanation}` : ""
  } Try connecting again; if it keeps failing, report this error.`;

  if (result.reason === "spotify_unavailable") {
    throw new UpstreamError({ service: "spotify", message: text, status: 503 });
  }

  throw new Error(text);
}

export default function AccountPage() {
  const location = useLocation();
  const navigate = useNavigate();

  const [outcome] = createSignal(
    untrack(() =>
      statsOutcome(typeof window === "undefined" ? "" : window.location.search),
    ),
  );

  const statsEnabled = () => outcome()?.kind === "enabled";
  const statsDenied = () => outcome()?.kind === "denied";

  const result = untrack(() => outcome());

  failOnStatsHandshake(result);

  const stats = createMemo(() => accountApi.status());

  onSettled(() => {
    if (statsEnabled()) capture("stats_sync_enabled", {});
    else if (statsDenied()) capture("stats_sync_denied", {});
  });

  createEffect(
    () => location.search,
    (search) => {
      if (search) navigate("/account", { replace: true });
    },
  );

  const actions = createAccountActions(stats, () => refresh(stats));

  createShortcut(
    ["Shift", "D"],
    () => void actions.disableStats(),
    { preventDefault: false },
  );

  return (
    <main class="page app-main">
      <PageHeader title="Account" eyebrow="Stats Sync" />

      <AccountNotices
        statsEnabled={statsEnabled()}
        statsDenied={statsDenied()}
        statsDisabled={actions.statsDisabled()}
        refreshError={actions.refreshError()}
        onRetryRefresh={() => void actions.retryRefresh()}
        actionError={actions.actionError()}
      />

      <Loading
        fallback={<p class="meta">Loading_</p>}
      >
        <section class="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]">
          <ListeningStatsCard
            status={actions.status()}
            disabling={actions.disabling()}
            onDisable={() => void actions.disableStats()}
          />
          <div class="grid content-start gap-8">
            <ExportDataCard
              exporting={actions.exporting()}
              onExport={(format) => void actions.exportListeningData(format)}
            />
            <DangerZoneCard
              deleting={actions.deleting()}
              onDelete={() => void actions.deleteAccountData()}
            />
          </div>
        </section>
      </Loading>

      <p class="meta mt-10">
        <a href="/privacy" class="underline">
          Privacy
        </a>
        {" · "}
        <a href="/security" class="underline">
          Security
        </a>
      </p>
    </main>
  );
}
