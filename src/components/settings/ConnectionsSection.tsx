import { Radio, RadioGroup, RadioIndicator } from "@ui-sdk/solid/radio";
import { Switch as SdkSwitch, SwitchThumb } from "@ui-sdk/solid/switch";
import {
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";

import {
  ServiceId,
  type Config,
  type Connection,
  type SessionIdentity,
} from "~/api";
import { capture } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { markPendingFirstSync } from "~/client/firstSync";
import { missingWriteScopes, scopeUpgradeHref } from "~/client/scopes";
import { useSession } from "~/client/session";
import {
  connectionState,
  connectionStatusLabel,
  formatAddedDate,
  formatCount,
  historySyncCopy,
  permissionLabel,
} from "~/lib/settings";
import { Alert } from "~/ui/Alert";
import { Button, buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";
import {
  Dialog,
  DialogContent,
} from "~/ui/Dialog";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";
import { Skeleton } from "~/ui/Skeleton";
import { toast } from "~/ui/Toast";

/** Where a reconnect or a new link comes back to. */
const settingsPath = "/settings/connections";

/** The OAuth start URL that links or refreshes one connection. */
function connectHref(service: ServiceId): string {
  const query = new URLSearchParams({
    intent: "link",
    access: "read",
    return: settingsPath,
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  return `/api/auth/${service}/start?${query.toString()}`;
}

const statusTones = {
  connected: "bg-up-bg text-up",
  "needs-reconnect": "bg-down-bg text-down",
  paused: "bg-prev text-mute",
  offline: "bg-prev text-mute",
} as const;

function StatusPill(props: { state: ReturnType<typeof connectionState> }) {
  return (
    <span
      class={`rounded-pill px-2.5 py-1 text-small font-medium ${statusTones[props.state]}`}
    >
      {connectionStatusLabel(props.state)}
    </span>
  );
}

interface CardProps {
  readonly connection: Connection;
  readonly canDisconnect: boolean;
  readonly onSync: (id: string, enabled: boolean) => void;
  readonly onDisconnected: (id: string) => void;
  readonly now: number;
}

/**
 * One linked service as a row of the connections card: who it is, its history
 * switch, what it can access, and the reconnect and disconnect actions.
 */
function ConnectionCard(
  props: CardProps & { readonly services: Config["services"] | null },
) {
  const flags = () => props.services;

  const service = () => props.connection.identity.service;
  const label = () => serviceLabel(service());
  const capabilities = () => flags()?.[service()]?.capabilities;
  const enabled = () => flags()?.[service()]?.enabled === true;
  const state = () => connectionState(props.connection.identity, enabled());
  const canSync = () => capabilities()?.history.api !== "none";
  const needsScopes = () =>
    (capabilities()?.library.playlists ?? "none") !== "none" &&
    missingWriteScopes(service(), props.connection.identity.scopes).length > 0;
  const permission = () => {
    const caps = capabilities();

    if (caps === undefined) return "Read only";

    return permissionLabel(caps, !needsScopes());
  };

  const [open, setOpen] = createSignal(false);
  const [choice, setChoice] = createSignal<"keep" | "delete">("keep");
  const [removing, setRemoving] = createSignal(false);

  const confirm = async () => {
    setRemoving(true);

    try {
      const result = await api.disconnect(
        props.connection.identity.id,
        choice() === "delete",
      );

      props.onDisconnected(props.connection.identity.id);
      setOpen(false);
      toast(`${label()} disconnected`, {
        description:
          result.deletedPlays > 0
            ? `${formatCount(result.deletedPlays)} plays were deleted.`
            : "Your plays were kept.",
      });
    } catch (cause) {
      toast(`Couldn't disconnect ${label()}`, {
        description: apiFailureMessage(cause),
      });
    } finally {
      setRemoving(false);
    }
  };

  const identity = () => props.connection.identity;

  return (
    <li class="py-4 first:pt-0 last:pb-0">
      <div class="flex items-start gap-3">
        <ServiceIcon service={service()} size="md" />
        <div class="min-w-0 flex-1">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="text-body font-semibold text-ink">{label()}</h3>
              <p class="truncate text-small text-mute">
                {identity().displayName ?? identity().email ?? "Your account"}
                {" · "}
                Added {formatAddedDate(identity().createdAt)}
              </p>
            </div>
            <StatusPill state={state()} />
          </div>

          <div class="mt-3 flex items-start gap-3">
            <SdkSwitch
              aria-label={`History sync for ${label()}`}
              checked={identity().historySync !== "off"}
              disabled={state() !== "connected"}
              onCheckedChange={(checked) =>
                props.onSync(identity().id, checked)
              }
              class="mt-0.5 shrink-0"
            >
              <SwitchThumb />
            </SdkSwitch>
            <p class="min-w-0 flex-1 text-small text-mute">
              {historySyncCopy(
                identity(),
                state(),
                label(),
                { canSync: canSync(), canWrite: capabilities()?.library.playlists !== "none" },
                props.now,
              )}
            </p>
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-small">
            <span class="text-mute">{permission()}</span>
            <Show when={needsScopes() && state() !== "offline"}>
              <a
                class="no-underline font-semibold text-cobalt hover:underline"
                href={scopeUpgradeHref(service(), settingsPath)}
              >
                Allow playlist access
              </a>
            </Show>
            {/* A minimum width of zero lets the buttons wrap onto their own
                lines at large text instead of forcing the row wider than the
                card. */}
            <div class="ml-auto flex min-w-0 flex-wrap items-center gap-2">
              <Show
                when={
                  identity().historySync === "paused" &&
                  state() !== "needs-reconnect"
                }
              >
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => props.onSync(identity().id, true)}
                >
                  Resume
                </Button>
              </Show>
              {/* A disabled service 404s its auth route, so there is nothing
                  to reconnect to until it launches. */}
              <Show when={state() !== "offline"}>
                <a
                  class={buttonStyles("secondary", "sm")}
                  href={connectHref(service())}
                >
                  Reconnect
                </a>
              </Show>
              <Button
                variant="ghost"
                size="sm"
                class="text-mute"
                disabled={!props.canDisconnect}
                onClick={() => setOpen(true)}
              >
                Disconnect
              </Button>
            </div>
          </div>
        </div>
      </div>

      <Dialog open={open()} onOpenChange={setOpen}>
        <DialogContent
          title={`Disconnect ${label()}?`}
          description={
            props.connection.plays > 0
              ? `You have ${formatCount(props.connection.plays)} plays from ${label()}. Choose what happens to them.`
              : `You have no plays from ${label()} yet.`
          }
          footer={
            <>
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="danger"
                loading={removing()}
                onClick={() => void confirm()}
              >
                Disconnect {label()}
              </Button>
            </>
          }
        >
          <RadioGroup
            aria-label={`What happens to your ${label()} plays`}
            value={choice()}
            onValueChange={(value) => {
              if (value === "keep" || value === "delete") setChoice(value);
            }}
          >
            <div class="space-y-2">
              <label
                class={`flex cursor-pointer items-start gap-3 rounded-control border-2 p-4 transition-colors ${
                  choice() === "keep"
                    ? "border-ink bg-paper"
                    : "border-line bg-surface hover:border-mute/40"
                }`}
              >
                <Radio value="keep">
                  <RadioIndicator />
                </Radio>
                <span class="min-w-0">
                  <span class="block text-body font-semibold text-ink">
                    Keep history from {label()}
                  </span>
                  <span class="mt-1 block text-small text-mute">
                    {formatCount(props.connection.plays)} plays stay in your
                    account. Charts, totals and your public page keep them.
                  </span>
                </span>
              </label>

              <label
                class={`flex items-start gap-3 rounded-control border-2 p-4 transition-colors ${
                  choice() === "delete"
                    ? "border-down bg-down-bg/50"
                    : "border-line bg-surface"
                } ${props.connection.plays === 0 ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:border-mute/40"}`}
              >
                <Radio value="delete" disabled={props.connection.plays === 0}>
                  <RadioIndicator />
                </Radio>
                <span class="min-w-0">
                  <span class="block text-body font-semibold text-down">
                    Also delete {formatCount(props.connection.plays)} plays from{" "}
                    {label()}
                  </span>
                  <span class="mt-1 block text-small text-down">
                    Removes them from every total and chart. This can't be
                    undone.
                  </span>
                </span>
              </label>
            </div>
          </RadioGroup>

          <p class="mt-3 text-small text-mute">
            You can reconnect {label()} at any time.
          </p>
        </DialogContent>
      </Dialog>
    </li>
  );
}

/**
 * Connections (T33): every linked service, plus each service the flags make
 * available so a second one can be added without leaving Settings.
 */
export function ConnectionsSection() {
  const session = useSession();
  const [connections, setConnections] = createSignal<
    ReadonlyArray<Connection> | null
  >(null);
  const [config, setConfig] = createSignal<Config | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  const now = Date.now();

  const load = async () => {
    setError(null);

    try {
      const [view, loaded] = await Promise.all([
        api.connections(),
        api.config().catch(() => null),
      ]);

      setConfig(loaded);
      setConnections(view.connections);
    } catch (cause) {
      setError(apiFailureMessage(cause));
    }
  };

  onSettled(() => {
    void load();
  });

  /** The per-request config, falling back to the embedded session snapshot. */
  const services = () => {
    const loaded = config()?.services;

    if (loaded !== undefined) return loaded;

    const state = session.state();

    return state.status === "signed-in" ? state.data.flags.services : null;
  };

  const replace = (updated: Connection) =>
    setConnections((current) =>
      current?.map((entry) =>
        entry.identity.id === updated.identity.id ? updated : entry,
      ) ?? null,
    );

  const updateIdentity = (id: string, patch: Partial<SessionIdentity>) => {
    const state = session.state();

    if (state.status !== "signed-in") return;

    session.set({
      ...state.data,
      identities: state.data.identities.map((identity) =>
        identity.id === id ? { ...identity, ...patch } : identity,
      ),
    });
  };

  const setSync = async (id: string, enabled: boolean) => {
    try {
      const updated = await api.setConnectionSync(id, enabled ? "on" : "off");

      replace(updated);
      updateIdentity(id, {
        historySync: updated.identity.historySync,
        historyConsentedAt: updated.identity.historyConsentedAt,
      });
      capture("history_sync_changed", {
        service: updated.identity.service,
        enabled,
      });

      if (enabled && updated.plays === 0) {
        const state = session.state();

        if (state.status === "signed-in") {
          try {
            const all = await api.insights({ range: "all" });

            if (all.totals.listens === 0) {
              markPendingFirstSync(state.data.account.id);
            }
          } catch {
            // The setting is saved; only the first-sync notice is skipped.
          }
        }
      }
    } catch (cause) {
      toast("Couldn't change history sync", {
        description: apiFailureMessage(cause),
      });
    }
  };

  const disconnected = (id: string) => {
    setConnections((current) =>
      current?.filter((entry) => entry.identity.id !== id) ?? null,
    );

    const state = session.state();

    if (state.status === "signed-in") {
      session.set({
        ...state.data,
        identities: state.data.identities.filter((identity) => identity.id !== id),
      });
    }
  };

  const unlinked = createMemo(() => {
    const linked = new Set(
      (connections() ?? []).map((entry) => entry.identity.service),
    );
    const available = services();

    if (available === null) return [];

    return ServiceId.literals.filter(
      (service) => available[service]?.enabled === true && !linked.has(service),
    );
  });

  const canDisconnect = () => (connections()?.length ?? 0) > 1;

  return (
    <Show
      when={error() === null}
      fallback={
        <Alert tone="danger" title="Couldn't load your connections">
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
      <Show
        when={connections() !== null}
        fallback={
          <Card>
            <div class="space-y-4" aria-busy="true">
              <Skeleton class="h-24 w-full" />
              <Skeleton class="h-24 w-full" />
            </div>
          </Card>
        }
      >
        <Card>
          <ul class="divide-y divide-line">
            <For each={connections() ?? []}>
              {(connection) => (
                <ConnectionCard
                  connection={connection}
                  services={services()}
                  canDisconnect={canDisconnect()}
                  onSync={(id, enabled) => void setSync(id, enabled)}
                  onDisconnected={disconnected}
                  now={now}
                />
              )}
            </For>

            <For each={unlinked()}>
              {(service) => (
                <li class="flex items-center gap-3 py-4 first:pt-0 last:pb-0">
                  <ServiceIcon service={service} size="md" />
                  <div class="min-w-0 flex-1">
                    <h3 class="text-body font-semibold text-ink">
                      {serviceLabel(service)}
                    </h3>
                    <p class="text-small text-mute">
                      {services()?.[service]?.capabilities.history.api === "none"
                        ? "Not connected. Connect to write playlists."
                        : "Not connected. Connect to read history and write playlists."}
                    </p>
                  </div>
                  <a
                    class={buttonStyles("secondary", "sm", "shrink-0")}
                    href={connectHref(service)}
                  >
                    Connect
                  </a>
                </li>
              )}
            </For>
          </ul>

          <Show when={connections()?.length === 1}>
            <p class="mt-4 border-t border-line pt-4 text-small text-mute">
              You sign in with your only service, so it can't be disconnected.
              Connect another first.
            </p>
          </Show>
        </Card>
      </Show>
    </Show>
  );
}
