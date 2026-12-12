import type { HistoryPrecision, ServiceId, SessionIdentity } from "~/api";

/**
 * The connection the overview may turn history on for.
 *
 * A signed-in account can have several connections, and only some of them can
 * record listening history. Pick the first one that is active, is not already
 * recording, and whose service still reports a history API. A paused
 * connection is eligible: resuming it only needs the switch.
 */
export function historyEnableTarget(
  identities: readonly SessionIdentity[],
  precision: (service: ServiceId) => HistoryPrecision,
): SessionIdentity | null {
  for (const identity of identities) {
    if (identity.status !== "active") continue;
    if (identity.historySync === "on") continue;
    if (precision(identity.service) === "none") continue;

    return identity;
  }

  return null;
}
