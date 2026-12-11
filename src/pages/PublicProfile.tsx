import { useParams } from "@solidjs/router";
import {
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";

import type { PublicProfile } from "~/api";
import { api } from "~/client/api";
import { readPublicProfileSnapshot } from "~/client/profilePage";
import { useSession } from "~/client/session";
import { ArtistCover } from "~/components/ArtistCover";
import { CoverImage } from "~/components/CoverImage";
import { Seo } from "~/components/Seo";
import { ShareMenu } from "~/components/ShareMenu";
import { averagePlayMinutes } from "~/lib/overview";
import {
  profileHours,
  profileListens,
  profilePath,
  profilePeriodChoices,
  profilePeriodLabel,
  profilePeriodShortLabel,
  profileSeo,
  profileSummaryFor,
} from "~/lib/profile";
import { pageSeoFor, siteUrl } from "~/lib/seo";
import { externalHref } from "~/lib/url";
import { buttonStyles } from "~/ui/Button";
import { initialsFor } from "~/ui/initials";
import { Segmented } from "~/ui/Segmented";
import { Tile } from "~/ui/Tile";

import NotFoundPage from "./NotFound";

/**
 * A public profile (T34, `/@name`, ARCHITECTURE §11).
 *
 * The server resolves the view before the render and the document embeds it,
 * so the page, its Open Graph tags and the share card all describe the same
 * numbers, and a social crawler sees them without running JavaScript. A
 * name nobody holds and a name without a public profile are the same 404
 * page: a handle is the public address, so holding one is what publishes it.
 *
 * The page never draws a hidden block, a timestamp from the history, a recent
 * play or a sparkline: the public summary carries only the high-level totals
 * and the two ranked lists, and it omits a section entirely when the owner
 * turned it off.
 */

/** The copy for a missing profile: a real 404, never an indexable page. */
const missingProfileSeo = pageSeoFor("/does-not-exist");

const gradients = [
  "from-[#F2A65A] to-[#7B3F61]",
  "from-[#8FB8A8] to-[#31564C]",
  "from-[#B9A7FF] to-[#4B3A8C]",
  "from-[#9AA7FF] to-[#3B4BA8]",
  "from-[#A9C98F] to-[#41653B]",
] as const;

const gradient = (index: number) =>
  gradients[index % gradients.length] ?? gradients[0];

/** Days in a preset period, for the tile's "about N a day" hint. */
const periodDays = (period: PublicProfile["period"]): number | null =>
  period === "30d"
    ? 30
    : period === "6m"
      ? 182
      : period === "1y"
        ? 365
        : null;

function ArrowRight() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4"
      aria-hidden="true"
    >
      <path d="M4 12h15" />
      <path d="m13 5 7 7-7 7" />
    </svg>
  );
}

function ProfileAvatar(props: { name: string; src: string | null }) {
  return (
    <span class="grid size-14 shrink-0 place-items-center overflow-hidden rounded-pill bg-lilac text-[1.125rem] font-bold text-ink md:size-[72px] md:text-[1.375rem]">
      <Show when={props.src} fallback={initialsFor(props.name)}>
        {(src) => <img src={src()} alt="" class="size-full object-cover" />}
      </Show>
    </span>
  );
}

export default function PublicProfilePage() {
  const params = useParams();
  const session = useSession();
  const snapshot = readPublicProfileSnapshot();
  // `/:handle` is the router's only way to match a segment that starts with a
  // literal character, so the page proves the prefix itself.
  const handle = () => params["handle"] ?? "";
  const isProfilePath = () => handle().startsWith("@");
  // The server-rendered snapshot is the first paint; a page left open polls
  // for new plays and replaces it without a reload.
  const [view, setView] = createSignal<PublicProfile | null>(
    isProfilePath() ? (snapshot?.view ?? null) : null,
  );

  // The owner gets the "Download image" item; a visitor does not. The view
  // deliberately carries no account id, so ownership is checked against the
  // signed-in profile once, after mount.
  const [owner, setOwner] = createSignal(false);

  onSettled(() => {
    const current = view();

    if (current === null || !session.signedIn()) return;

    void api
      .profile()
      .then((profile) => {
        setOwner(profile.username === current.username);
      })
      .catch(() => {
        // No session or no public profile: the visitor's menu is correct.
      });
  });

  const refreshIntervalMs = 300_000;

  onSettled(() => {
    if (!isProfilePath()) return;

    let disposed = false;
    let refreshing = false;
    let refreshedAt = Date.now();

    const refresh = async () => {
      const name = view()?.username;

      if (name === undefined || refreshing) return;

      refreshing = true;

      try {
        const next = await api.publicProfile(name);

        if (disposed) return;

        setView(next);
        refreshedAt = Date.now();
      } catch {
        // A failed refresh keeps the last good numbers; the next tick retries.
      } finally {
        refreshing = false;
      }
    };

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, refreshIntervalMs);

    const onVisibilityChange = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - refreshedAt >= refreshIntervalMs
      ) {
        void refresh();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  });

  return (
    <Show
      when={view()}
      fallback={
        <>
          {/* A missing profile is the only page in this route; any other
              single segment (`/typo`) already has the site-wide tags from
              RootLayout, so a second set would duplicate them. */}
          <Show when={isProfilePath()}>
            <Seo
              title={missingProfileSeo.title}
              description={missingProfileSeo.description}
              path={missingProfileSeo.path}
              publicPage={false}
            />
          </Show>
          <NotFoundPage />
        </>
      }
    >
      {(profile) => {
        const seo = () => profileSeo(profile());
        const periods = () => profile().periods;
        // The first enabled period is the default every reader starts on, and
        // the one the share card and OG tags describe. Switching only swaps
        // which summary block the page draws; no request is made.
        const [period, setPeriod] = createSignal(
          profile().periods[0] ?? profile().period,
        );
        // A refresh can enable or disable periods; the viewer keeps their
        // choice while it still exists and falls back to the first one.
        const currentPeriod = () =>
          periods().includes(period())
            ? period()
            : (periods()[0] ?? profile().period);
        const summary = createMemo(() =>
          profileSummaryFor(profile(), currentPeriod()),
        );
        const totals = () => summary().totals;
        const topArtists = () => summary().topArtists;
        const topTracks = () => summary().topTracks;
        // Periods only mean something when at least one section is shared.
        const sharesData = () =>
          totals() !== null || topArtists() !== null || topTracks() !== null;
        const shareUrl = () => `${siteUrl}${profilePath(profile().username)}`;
        const perDay = () => {
          const days = periodDays(summary().period);
          const listens = totals()?.listens ?? 0;

          return days === null || listens === 0
            ? null
            : Math.max(1, Math.round(listens / days));
        };
        const perTrack = () => {
          const current = totals();

          return current === null
            ? null
            : averagePlayMinutes(current.listeningMs, current.listens);
        };

        return (
          <main class="page-enter mx-auto w-full max-w-[1000px] px-page pb-10 pt-3 md:pt-6">
            <Seo
              title={seo().title}
              path={profilePath(profile().username)}
              publicPage
              description={seo().description}
              image={seo().image}
              imageAlt={seo().imageAlt}
              breadcrumbs={[
                { name: "Home", path: "/" },
                {
                  name: `@${profile().username}`,
                  path: profilePath(profile().username),
                },
              ]}
              profile={{
                username: profile().username,
                displayName: profile().displayName,
                description: seo().description,
                canonical: seo().canonical,
                avatarUrl: profile().avatarUrl,
                updatedAt: profile().updatedAt,
              }}
            />

            <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
              {/* Phones give the name the whole row and wrap Share beneath it,
                  so a name is never squeezed into a column beside the button;
                  the 9rem floor still holds at 200% text. */}
              <div class="flex min-w-[9rem] flex-1 basis-full items-center gap-3.5 md:basis-auto md:gap-5">
                <ProfileAvatar
                  name={profile().displayName}
                  src={profile().avatarUrl}
                />
                <div class="min-w-0">
                  <h1 class="break-words text-[1.75rem] font-bold leading-[1.02] tracking-[-0.035em] text-ink sm:text-[1.875rem] md:text-[2.5rem]">
                    {profile().displayName}
                  </h1>
                  <div class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span class="break-all text-small text-mute md:text-body">
                      @{profile().username}
                    </span>
                    <Show when={periods().length === 1}>
                      <span class="rounded-pill bg-prev px-2 py-0.5 text-[0.75rem] font-medium leading-[1.4] text-ink">
                        <span class="hidden md:inline">
                          {profilePeriodLabel(profile().period)}
                        </span>
                        <span class="md:hidden">
                          {profilePeriodShortLabel(profile().period)}
                        </span>
                      </span>
                    </Show>
                  </div>
                </div>
              </div>

              <ShareMenu
                class="ml-auto shrink-0 md:ml-0"
                heading="Share this profile"
                url={shareUrl()}
                title={seo().title}
                downloadUrl={owner() ? "/api/me/card.png" : undefined}
                downloadName={`spotistats-${profile().username}.png`}
              />
            </header>

            {/* One period is a label; more than one is a choice. The switcher
                replaces the static chip and only lists what the owner enabled,
                so a hidden period can never be selected. */}
            <Show when={sharesData() && periods().length > 1}>
              <Segmented
                label="Period"
                options={profilePeriodChoices(periods())}
                value={currentPeriod()}
                onValueChange={setPeriod}
                class="mt-4 w-full [&_[data-slot=segmented-control-item]]:flex-1 md:w-auto md:[&_[data-slot=segmented-control-item]]:flex-none"
              />
            </Show>

            {/* Three across on a phone, fewer once the enlarged value no
                longer fits: 6.5rem keeps three at 390 without clipping. */}
            <Show when={totals()}>
              {(current) => (
                <div class="mt-4 grid grid-cols-[repeat(auto-fit,minmax(min(100%,6.5rem),1fr))] gap-2 md:mt-6 md:gap-gap">
                  <Tile
                    tone="cobalt"
                    label="Listens"
                    value={profileListens(current().listens)}
                    sub={
                      perDay() === null
                        ? undefined
                        : `about ${perDay()?.toLocaleString()} a day`
                    }
                    class="min-h-[84px] md:min-h-[124px]"
                  />
                  <Tile
                    tone="coral"
                    label={
                      <>
                        <span class="hidden md:inline">Listening time</span>
                        <span class="md:hidden">Hours</span>
                      </>
                    }
                    value={`${profileHours(current().listeningMs)}h`}
                    sub={
                      perTrack() === null
                        ? undefined
                        : `${perTrack()}m per track`
                    }
                    class="min-h-[84px] md:min-h-[124px]"
                  />
                  <Tile
                    tone="butter"
                    label="Streak"
                    value={
                      <>
                        {current().streak.current.toLocaleString()}
                        <span class="text-[0.62em]">
                          <span class="hidden md:inline"> days</span>
                        </span>
                      </>
                    }
                    sub={`longest ${current().streak.longest.toLocaleString()} days`}
                    class="min-h-[84px] md:min-h-[124px]"
                  />
                </div>
              )}
            </Show>

            <Show when={topArtists() !== null || topTracks() !== null}>
              <div
                class={`mt-gap grid gap-gap ${
                  topArtists() !== null && topTracks() !== null
                    ? "md:grid-cols-2"
                    : ""
                }`}
              >
                <Show when={topArtists()}>
                  {(artists) => {
                    const most = () =>
                      Math.max(1, artists()[0]?.listens ?? 1);

                    return (
                      <section class="min-w-0 rounded-tile bg-surface p-pad">
                        <header class="flex items-center justify-between gap-4">
                          <h2 class="text-card-title font-semibold text-ink">
                            Top artists
                          </h2>
                          <Show when={totals()}>
                            {(current) => (
                              <span class="text-small text-mute">
                                All {current().artists.toLocaleString()} artists
                              </span>
                            )}
                          </Show>
                        </header>

                        <Show
                          when={artists().length > 0}
                          fallback={
                            <p class="mt-3 text-small text-mute">
                              No artists in this period.
                            </p>
                          }
                        >
                          <ol class="mt-4 space-y-3">
                            <For each={artists()}>
                              {(artist) => (
                                <li class="flex items-center gap-2.5">
                                  <ArtistCover
                                    src={artist.imageUrl}
                                    name={artist.name}
                                  />
                                  <div class="min-w-0 flex-1">
                                    <div class="flex items-baseline justify-between gap-3">
                                      <span class="truncate text-body font-normal text-ink">
                                        {artist.name}
                                      </span>
                                      <span class="shrink-0 font-mono text-[0.6875rem] text-mute">
                                        {artist.listens.toLocaleString()} plays
                                      </span>
                                    </div>
                                    <div class="mt-1.5 h-1.5 overflow-hidden rounded-pill bg-prev">
                                      <div
                                        class="h-full origin-left rounded-pill bg-ink"
                                        style={{
                                          transform: `scaleX(${artist.listens / most()})`,
                                        }}
                                      />
                                    </div>
                                  </div>
                                </li>
                              )}
                            </For>
                          </ol>
                        </Show>
                      </section>
                    );
                  }}
                </Show>

                <Show when={topTracks()}>
                  {(tracks) => (
                    <section class="min-w-0 overflow-hidden rounded-tile bg-surface">
                      <header class="flex items-center justify-between gap-4 border-b border-line p-pad py-3">
                        <h2 class="text-card-title font-semibold text-ink">
                          Top tracks
                        </h2>
                        <Show when={tracks().length > 0}>
                          <span class="text-small text-mute">
                            Top {tracks().length}
                          </span>
                        </Show>
                      </header>

                      <Show
                        when={tracks().length > 0}
                        fallback={
                          <p class="px-pad py-6 text-small text-mute">
                            No tracks in this period.
                          </p>
                        }
                      >
                        <ol class="pb-1">
                          <For each={tracks()}>
                            {(track, index) => (
                              <li class="flex items-center gap-3 border-t border-line px-pad py-2.5 first:border-t-0">
                                <span
                                  aria-hidden="true"
                                  class="w-5 shrink-0 font-mono text-[0.6875rem] text-mute"
                                >
                                  {String(index() + 1).padStart(2, "0")}
                                </span>
                                <Show
                                  when={externalHref(track.imageUrl)}
                                  fallback={
                                    <span
                                      aria-hidden="true"
                                      class={`size-9 shrink-0 rounded-control bg-linear-to-br ${gradient(index())}`}
                                    />
                                  }
                                >
                                  {(src) => (
                                    <CoverImage
                                      src={src()}
                                      alt=""
                                      class="size-9 shrink-0 rounded-control bg-prev object-cover"
                                    />
                                  )}
                                </Show>
                                <div class="min-w-0 flex-1">
                                  <p class="truncate text-body font-normal leading-tight text-ink">
                                    {track.name}
                                  </p>
                                  <p class="truncate text-small text-mute">
                                    {track.artistNames ?? "Unknown artist"}
                                  </p>
                                </div>
                              </li>
                            )}
                          </For>
                        </ol>
                      </Show>
                    </section>
                  )}
                </Show>
              </div>
            </Show>

            <section class="mt-gap rounded-tile bg-ink p-pad text-white md:flex md:items-center md:justify-between md:gap-8 md:px-6 md:py-5">
              <div>
                <h2 class="text-[1.375rem] font-bold leading-[1.1] tracking-[-0.03em] md:text-[1.625rem]">
                  Make your own on Spotistats
                </h2>
                <p class="mt-1.5 text-small text-white/70">
                  Every play, saved in one place you own.
                  <span class="hidden sm:inline"> Free and open source.</span>
                </p>
              </div>
              <a
                href="/signin"
                class={`${buttonStyles("primary", "md")} mt-4 w-full md:mt-0 md:w-auto`}
              >
                <ArrowRight />
                Get started
              </a>
            </section>
          </main>
        );
      }}
    </Show>
  );
}
