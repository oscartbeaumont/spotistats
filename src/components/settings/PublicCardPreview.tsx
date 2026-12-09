import { Show } from "solid-js";

import type { ListeningInsights, ProfileView } from "~/api";
import {
  formatCount,
  formatListeningHours,
  periodLabels,
} from "~/lib/settings";
import { Avatar } from "~/ui/Avatar";

/**
 * The public card as Settings previews it (T33).
 *
 * It renders the same fields the public page will, from the settings that are
 * on screen rather than the ones that were saved, so flipping a toggle updates
 * the preview before the request lands.
 */
export function PublicCardPreview(props: {
  displayName: string;
  username: string | null;
  profile: ProfileView | null;
  insights: ListeningInsights | null;
  avatarUrl: string | null;
}) {
  const openable = () => props.username !== null && props.profile?.isPublic === true;

  const totals = () => {
    const profile = props.profile;
    const insights = props.insights;

    if (profile === null || insights === null) return null;
    if (!profile.showTotals) return null;

    return [
      {
        tone: "bg-cobalt text-white",
        value: formatCount(insights.totals.listens),
      },
      {
        tone: "bg-coral text-ink",
        value: formatListeningHours(insights.totals.listeningMs),
      },
      {
        tone: "bg-butter text-ink",
        value: formatCount(insights.totals.artists),
      },
    ] as const;
  };

  return (
    <div class="min-w-0">
      {/* Sits inside the public page card, so it is a labelled block rather
          than a card of its own. */}
      <div class="mb-2 flex items-center justify-between gap-3">
        <h4 class="text-small font-semibold uppercase tracking-[0.06em] text-mute">
          Preview
        </h4>
        <Show
          when={openable()}
          fallback={<span class="text-small text-mute">Open</span>}
        >
          <a
            href={`/@${props.username ?? ""}`}
            target="_blank"
            rel="noreferrer"
            class="no-underline text-small font-semibold text-cobalt hover:underline"
          >
            Open
          </a>
        </Show>
      </div>
      <div class="rounded-control bg-paper p-3.5">
        <div class="flex items-center gap-3">
          <Avatar
            name={props.displayName}
            src={props.profile?.showAvatar === true ? props.avatarUrl : null}
            size="md"
          />
          <div class="min-w-0">
            <p class="truncate text-body font-semibold text-ink">
              {props.displayName}
            </p>
            <Show
              when={props.username}
              fallback={<p class="text-small text-mute">No username yet</p>}
            >
              {(username) => (
                <p class="truncate text-small text-mute">@{username()}</p>
              )}
            </Show>
          </div>
        </div>

        <Show
          when={totals()}
          fallback={
            <p class="mt-3 text-small text-mute">
              <Show
                when={props.username !== null}
                fallback="Claim a username to preview your page."
              >
                {props.profile?.showTotals === false
                  ? "Totals are hidden on your public page."
                  : "Your totals appear here once your history syncs."}
              </Show>
            </p>
          }
        >
          {(values) => (
            <div class="mt-3 grid grid-cols-3 gap-1.5">
              {values().map((value) => (
                <div class={`min-w-0 rounded-[6px] p-2 ${value.tone}`}>
                  <p class="truncate text-[0.625rem] leading-tight opacity-90">
                    {periodLabels[props.profile?.period ?? "30d"]}
                  </p>
                  <p class="mt-1 truncate font-sans text-[1.1875rem] font-bold leading-none">
                    {value.value}
                  </p>
                </div>
              ))}
            </div>
          )}
        </Show>
      </div>
    </div>
  );
}
