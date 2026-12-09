import { useLocation, useNavigate } from "@solidjs/router";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select";
import {
  createEffect,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";

import type {
  ListeningInsights,
  StatsRange,
  TopKind,
  TopListSource,
  TopPage,
} from "~/api";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import { CoverImage } from "~/components/CoverImage";
import { staggerStyle } from "~/lib/motion";
import { isCurrentPage } from "~/lib/paging";
import {
  createShortcut,
  isEditableShortcutTarget,
  shortcutBlocked,
} from "~/lib/shortcut";
import { externalHref } from "~/lib/url";
import { Alert } from "~/ui/Alert";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Dialog, DialogContent } from "~/ui/Dialog";
import { Segmented } from "~/ui/Segmented";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";
import { Skeleton } from "~/ui/Skeleton";

type TopRow = TopPage["rows"][number];

/**
 * One screenful. The reference footer reads "Showing 12 of 412", so a page is
 * twelve rows and Load more appends the next twelve.
 */
const pageSize = 12;

const kinds = [
  { kind: "tracks", label: "Tracks", heading: "Track", href: "/top/tracks" },
  { kind: "artists", label: "Artists", heading: "Artist", href: "/top/artists" },
  { kind: "albums", label: "Albums", heading: "Album", href: "/top/albums" },
] as const satisfies ReadonlyArray<{
  kind: TopKind;
  label: string;
  heading: string;
  href: string;
}>;

/** The reference's four ranges. "4 weeks" is the contract's `30d`. */
const ranges = [
  { value: "30d", label: "4 weeks" },
  { value: "6m", label: "6 months" },
  { value: "1y", label: "1 year" },
  { value: "all", label: "All time" },
] as const satisfies ReadonlyArray<{ value: StatsRange; label: string }>;

const sourceCopy: Record<
  TopListSource,
  { label: string; description: string; long: string; short: string }
> = {
  history: {
    label: "Your history",
    description: "Every play since you connected",
    long: "Your history counts every play since you connected. Spotify and Last.fm rankings only cover what those services choose to show.",
    short: "Your history counts every play since you connected.",
  },
  spotify: {
    label: "Spotify's ranking",
    description: "What Spotify shows on your profile",
    long: "Spotify's ranking covers what Spotify shows on your profile, including listening from before Spotistats.",
    short: "Spotify's ranking covers what Spotify shows on your profile.",
  },
  lastfm: {
    label: "Last.fm's ranking",
    description: "Scrobbles since your account began",
    long: "Last.fm's ranking covers your scrobbles since your Last.fm account began, including listening from before Spotistats.",
    short: "Last.fm's ranking covers your scrobbles since your account began.",
  },
};

const numberFormat = new Intl.NumberFormat("en");
const formatNumber = (value: number) => numberFormat.format(value);

const rowId = (index: number) => `top-row-${index}`;

/** `?` opens the shortcut help, except while typing or inside a menu. */
const helpListener = (open: () => void) => (event: KeyboardEvent) => {
  if (event.repeat || event.key !== "?") return;
  if (isEditableShortcutTarget(event) || shortcutBlocked(event)) return;

  event.preventDefault();
  open();
};

/** The kind named by `/top/:kind`, defaulting to tracks. */
const kindFromPath = (pathname: string): TopKind => {
  if (pathname.endsWith("/artists")) return "artists";
  if (pathname.endsWith("/albums")) return "albums";

  return "tracks";
};

/** One row's visible content, shared by the link and the plain-row fallback. */
function RowContent(props: {
  row: TopRow;
  index: number;
  kind: TopKind;
}) {
  const title = () => props.row.name;
  const subtitle = () => {
    if (props.row.type === "artist") {
      return props.row.tracks === null || props.row.tracks === undefined
        ? "Artist"
        : `${formatNumber(props.row.tracks)} ${props.row.tracks === 1 ? "track" : "tracks"}`;
    }

    if (props.row.type === "track") {
      return props.row.artistNames ?? props.row.album ?? "";
    }

    return props.row.artistNames ?? "";
  };

  return (
    <>
      <span class="font-mono text-mono-data text-mute">
        {String(props.index + 1).padStart(2, "0")}
      </span>
      <CoverImage
        src={props.row.imageUrl}
        alt=""
        class="h-10 w-10 rounded-control bg-prev object-cover"
      />
      <span class="min-w-0">
        <span class="block truncate text-body font-normal text-ink">
          {title()}
        </span>
        <span class="mt-0.5 block truncate text-small text-mute">
          {subtitle()}
        </span>
      </span>
      <span class="text-right font-mono text-mono-data text-ink">
        <Show when={props.row.listens !== null}>
          {formatNumber(props.row.listens ?? 0)}
          <span class="md:hidden"> plays</span>
        </Show>
      </span>
      <span class="hidden min-w-0 items-center gap-1.5 text-small text-mute md:flex">
        <Show when={props.row.service}>
          {(service) => (
            <>
              <ServiceIcon service={service()} size="sm" />
              <span class="truncate">{serviceLabel(service())}</span>
            </>
          )}
        </Show>
      </span>
      <span class="flex justify-end text-mute" aria-hidden="true">
        <Show when={externalHref(props.row.externalUrl)}>
          <svg
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M7 17 17 7" />
            <path d="M8 7h9v9" />
          </svg>
        </Show>
      </span>
    </>
  );
}

const rowClass =
  "grid w-full grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_auto_1rem] items-center gap-3 px-pad py-3 text-left no-underline md:grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_4rem_7rem_1rem]";

/**
 * Top music (T30).
 *
 * Tracks, artists and albums from the plays we kept, or from Spotify's and
 * Last.fm's own rankings, which also cover listening from before Spotistats.
 * The list pages in place; only its first page animates in.
 */
export default function TopMusicPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useSession();

  const kind = () => kindFromPath(location.pathname);
  const kindInfo = () =>
    kinds.find((candidate) => candidate.kind === kind()) ?? kinds[0];

  const [range, setRange] = createSignal<StatsRange>("30d");
  const [source, setSource] = createSignal<TopListSource>("history");
  const [rows, setRows] = createSignal<readonly TopRow[]>([]);
  const [total, setTotal] = createSignal<number | null>(null);
  const [nextOffset, setNextOffset] = createSignal<number | null>(null);
  const [insights, setInsights] = createSignal<ListeningInsights | null>(null);
  const [firstLoading, setFirstLoading] = createSignal(true);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [firstError, setFirstError] = createSignal<string | null>(null);
  const [moreError, setMoreError] = createSignal<string | null>(null);
  const [firstPageCount, setFirstPageCount] = createSignal(0);
  const [active, setActive] = createSignal(-1);
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [sentinel, setSentinel] = createSignal<HTMLDivElement | null>(null);

  /** The request currently on screen; a page fetched for another is stale. */
  let current: { kind: TopKind; range: StatsRange; source: TopListSource } | null =
    null;

  const connections = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.identities : [];
  };

  const enabledServices = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.flags.services : null;
  };

  /** The sources this account can actually read (ARCHITECTURE §9). */
  const availableSources = () => {
    const options: Array<{ value: TopListSource; label: string }> = [
      { value: "history", label: sourceCopy.history.label },
    ];

    for (const service of ["spotify", "lastfm"] as const) {
      if (
        !connections().some((identity) => identity.service === service) ||
        enabledServices()?.[service]?.enabled !== true
      ) {
        continue;
      }

      options.push({ value: service, label: sourceCopy[service].label });
    }

    return options;
  };

  const loadFirst = async (request: {
    readonly kind: TopKind;
    readonly range: StatsRange;
    readonly source: TopListSource;
  }) => {
    current = request;
    const token = current;

    setFirstLoading(true);
    setFirstError(null);
    setMoreError(null);
    setLoadingMore(false);
    setRows([]);
    setTotal(null);
    setNextOffset(null);
    setInsights(null);
    setActive(-1);
    setSentinel(null);

    // The rail is secondary: a failed insights read must not blank a list
    // that loaded fine, so the two reads settle independently.
    const summary = api.insights({ range: token.range }).catch(() => null);

    try {
      const page = await api.top(token.kind, {
        range: token.range,
        source: token.source,
        limit: pageSize,
        offset: 0,
      });

      if (!isCurrentPage(token, current)) return;

      setRows(page.rows);
      setFirstPageCount(page.rows.length);
      setTotal(page.total);
      setNextOffset(page.nextOffset);

      void summary.then((value) => {
        if (value !== null && isCurrentPage(token, current)) setInsights(value);
      });
    } catch (error) {
      if (!isCurrentPage(token, current)) return;

      setFirstError(apiFailureMessage(error));
    } finally {
      if (isCurrentPage(token, current)) setFirstLoading(false);
    }
  };

  const loadMore = async () => {
    const request = current;
    const offset = nextOffset();

    if (
      request === null ||
      offset === null ||
      firstLoading() ||
      loadingMore()
    ) {
      return;
    }

    setLoadingMore(true);
    setMoreError(null);

    try {
      const page = await api.top(request.kind, {
        range: request.range,
        source: request.source,
        limit: pageSize,
        offset,
      });

      if (!isCurrentPage(request, current)) return;

      setRows((previous) => [...previous, ...page.rows]);
      setNextOffset(page.nextOffset);
    } catch (error) {
      if (!isCurrentPage(request, current)) return;

      setMoreError(apiFailureMessage(error));
    } finally {
      if (isCurrentPage(request, current)) setLoadingMore(false);
    }
  };

  // A range, source or tab change starts a fresh list. The effect reads them
  // synchronously, so every change enters one request and older pages drop.
  createEffect(
    () => ({ kind: kind(), range: range(), source: source() }),
    (request) => {
      void loadFirst(request);
    },
  );

  // Keep the source valid: a disconnected service disappears from the list,
  // and a native ranking has no one-year period.
  createEffect(
    () => ({ options: availableSources(), source: source(), range: range() }),
    (value) => {
      if (!value.options.some((option) => option.value === value.source)) {
        setSource("history");
      }

      if (value.source !== "history" && value.range === "1y") setRange("30d");
    },
  );

  // Load the next page when the footer comes into view. The explicit Load
  // more button stays as the keyboard and no-observer path.
  createEffect(
    () => sentinel(),
    (node) => {
      if (node === null || typeof IntersectionObserver === "undefined") return;

      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      });

      observer.observe(node);

      return () => observer.disconnect();
    },
  );

  const move = (delta: number) => {
    if (rows().length === 0) return;

    const next =
      active() < 0
        ? 0
        : Math.max(0, Math.min(rows().length - 1, active() + delta));

    setActive(next);
    document.getElementById(rowId(next))?.focus();
  };

  const openActive = () => {
    const row = rows()[active()];
    const href = externalHref(row?.externalUrl);

    if (href !== undefined) {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  };

  const cycleKind = () => {
    const index = kinds.findIndex((candidate) => candidate.kind === kind());
    const next = kinds[(index + 1) % kinds.length] ?? kinds[0];

    navigate(next.href);
  };

  const chooseRange = (value: StatsRange) => {
    if (value === "1y" && source() !== "history") {
      setRange("all");

      return;
    }

    setRange(value);
  };

  /**
   * The list shortcuts stand down while the help dialog is open, so its keys
   * cannot move rows or change the range behind it.
   */
  const shortcut = (
    keys: ReadonlyArray<string>,
    handler: (event: KeyboardEvent) => void,
  ) => createShortcut(keys, handler, { enabled: () => !helpOpen() });

  shortcut(["j"], () => move(1));
  shortcut(["ArrowDown"], () => move(1));
  shortcut(["k"], () => move(-1));
  shortcut(["ArrowUp"], () => move(-1));
  shortcut(["Enter"], () => openActive());
  shortcut(["1"], () => chooseRange("30d"));
  shortcut(["2"], () => chooseRange("6m"));
  shortcut(["3"], () => chooseRange("1y"));
  shortcut(["4"], () => setRange("all"));
  shortcut(["t"], () => cycleKind());

  onSettled(() => {
    const listener = helpListener(() => setHelpOpen(true));

    window.addEventListener("keydown", listener);

    return () => window.removeEventListener("keydown", listener);
  });

  const shortCopy = () => sourceCopy[source()].short;
  const longCopy = () => sourceCopy[source()].long;

  const emptyTitle = () => {
    if (source() !== "history") {
      return `${sourceCopy[source()].label} is empty for this range.`;
    }

    return "No plays in this range yet.";
  };

  const emptyBody = () => {
    if (source() !== "history") {
      return "Pick a wider range, or switch to your history.";
    }

    return "Turn on history in Connections, or pick a wider range. Your plays appear here as they sync.";
  };

  const rangeOptions = () =>
    ranges.map((option) => ({
      ...option,
      disabled: option.value === "1y" && source() !== "history",
    }));

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-10 pt-6 md:pt-8">
      <div class="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div class="min-w-0">
          <h1 class="text-h2 text-ink">Top music</h1>
          <p class="mt-2 text-body text-mute md:hidden">
            Every play we have kept, 4 weeks to all time.
          </p>
          <p class="mt-2 hidden text-body text-mute md:block">
            Every play we have kept, for the range you pick.
          </p>
        </div>
        <Segmented
          options={rangeOptions()}
          value={range()}
          onValueChange={chooseRange}
          label="Range"
          class="w-full [&_[data-slot=segmented-control-item]]:flex-1 md:w-auto md:[&_[data-slot=segmented-control-item]]:flex-none"
        />
      </div>

      <div class="mt-6 flex flex-wrap items-end justify-between gap-x-2 gap-y-2 border-b border-line">
        <nav aria-label="Top music kind" class="-mb-px flex gap-1">
          <For each={kinds}>
            {(item) => (
              <a
                href={item.href}
                aria-current={kind() === item.kind ? "page" : undefined}
                class={`no-underline relative inline-flex min-h-11 items-center px-1.5 text-body transition-colors duration-[var(--dur-hover)] md:px-3 ${
                  kind() === item.kind
                    ? "font-semibold text-ink after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:bg-ink md:after:inset-x-3"
                    : "text-mute hover:text-ink"
                }`}
              >
                {item.label}
              </a>
            )}
          </For>
        </nav>

        <div class="flex w-full min-w-0 flex-col items-stretch gap-1 pb-1 min-[360px]:w-36 min-[360px]:shrink-0 min-[360px]:items-end sm:max-w-48 md:w-48">
          <span class="hidden text-[0.6875rem] font-semibold leading-none tracking-[0.16em] text-mute md:block">
            SOURCE
          </span>
          <Select
            items={availableSources()}
            value={source()}
            onValueChange={(value) => {
              if (value !== null) setSource(value);
            }}
          >
            <SelectTrigger
              aria-label="Source"
              class="flex h-11 w-full min-w-0 items-center justify-between gap-2 rounded-control border border-line bg-surface px-3 text-left text-body text-ink"
            >
              <SelectValue class="block min-w-0 truncate" />
              <svg
                class="size-4 shrink-0 text-mute"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </SelectTrigger>
            <SelectContent class="min-w-[var(--anchor-width)] rounded-tile border border-line bg-surface p-1.5 font-sans text-body shadow-[0_18px_40px_rgb(18_18_18_/_0.16)]">
              <For each={availableSources()}>
                {(option) => (
                  <SelectItem
                    value={option.value}
                    class="cursor-pointer rounded-control px-3 py-2 outline-none data-highlighted:bg-prev"
                  >
                    {option.label}
                  </SelectItem>
                )}
              </For>
            </SelectContent>
          </Select>
        </div>
      </div>

      <p class="mt-3 text-small text-mute">
        <span class="md:hidden">{shortCopy()}</span>
        <span class="hidden md:inline">{longCopy()}</span>
      </p>

      <div class="mt-6 grid gap-gap lg:grid-cols-4">
        <section
          aria-label={`Top ${kindInfo().label.toLowerCase()}`}
          aria-busy={firstLoading() ? "true" : "false"}
          class="min-w-0 overflow-hidden rounded-tile bg-surface lg:col-span-3"
        >
          <Show
            when={!firstLoading()}
            fallback={
              // Shaped like the loaded card: the same column grid, twelve
              // rows at the real row height, and the counting footer, so the
              // list does not jump when the data replaces it.
              <div aria-hidden="true">
                <div class="hidden grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_4rem_7rem_1rem] items-center gap-3 border-b border-line px-pad py-2.5 text-small text-mute md:grid">
                  <span>#</span>
                  <span />
                  <span>{kindInfo().heading}</span>
                  <span class="text-right">Plays</span>
                  <span>Service</span>
                  <span />
                </div>
                <For each={Array.from({ length: pageSize }, (_, index) => index)}>
                  {() => (
                    <div
                      class={`${rowClass} border-b border-line last:border-b-0`}
                    >
                      <Skeleton class="h-3.5 w-5" />
                      <Skeleton class="h-10 w-10 rounded-control" />
                      <div class="min-w-0">
                        {/* The two text lines take the same height as the
                            real body and small lines, so the row does not
                            grow when the data lands. */}
                        <Skeleton class="h-[22px] w-48 max-w-full" />
                        <Skeleton class="mt-0.5 h-[19px] w-32 max-w-full" />
                      </div>
                      <Skeleton class="ml-auto h-3.5 w-8" />
                      <Skeleton class="hidden h-3.5 w-16 md:block" />
                      <Skeleton class="h-4 w-4 justify-self-end" />
                    </div>
                  )}
                </For>
                <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-pad py-2">
                  <Skeleton class="h-3.5 w-36" />
                  <Skeleton class="h-8 w-24 rounded-control" />
                </div>
              </div>
            }
          >
            <Show
              when={firstError() === null}
              fallback={
                <div class="p-pad">
                  <Alert tone="danger" title="Could not load top music">
                    <p>{firstError()}</p>
                    <Button
                      variant="secondary"
                      size="sm"
                      class="mt-3"
                      onClick={() =>
                        void loadFirst({
                          kind: kind(),
                          range: range(),
                          source: source(),
                        })
                      }
                    >
                      Retry
                    </Button>
                  </Alert>
                </div>
              }
            >
              <Show
                when={rows().length > 0}
                fallback={
                  <div class="p-pad">
                    <Alert tone="info" title={emptyTitle()}>
                      <p>{emptyBody()}</p>
                    </Alert>
                  </div>
                }
              >
                <div class="hidden grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_4rem_7rem_1rem] items-center gap-3 border-b border-line px-pad py-2.5 text-small text-mute md:grid">
                  <span>#</span>
                  <span />
                  <span>{kindInfo().heading}</span>
                  <span class="text-right">Plays</span>
                  <span>Service</span>
                  <span />
                </div>

                <ol class="list-none">
                  <For each={rows()}>
                    {(row, index) => {
                      const enters = () => index() < firstPageCount();
                      const style = () => (enters() ? staggerStyle(index()) : undefined);
                      // A stored URL is upstream data, not a safe link: only
                      // an http(s) one gets a link and an open action.
                      const href = () => externalHref(row.externalUrl);
                      const label = () =>
                        href() === undefined
                          ? undefined
                          : `Open ${row.name}${
                              row.service === null
                                ? ""
                                : ` in ${serviceLabel(row.service)}`
                            } (opens in a new tab)`;

                      return (
                        <li class="border-b border-line last:border-b-0">
                          <Show
                            when={href()}
                            fallback={
                              <div
                                id={rowId(index())}
                                tabindex="-1"
                                class={`${rowClass} outline-none focus:bg-prev ${enters() ? "enter" : ""}`}
                                style={style()}
                              >
                                <RowContent row={row} index={index()} kind={kind()} />
                              </div>
                            }
                          >
                            {(url) => (
                              <a
                                id={rowId(index())}
                                href={url()}
                                target="_blank"
                                rel="noreferrer"
                                aria-label={label()}
                                tabindex="-1"
                                data-shortcut-row
                                class={`${rowClass} outline-none transition-colors duration-[var(--dur-hover)] hover:bg-prev focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt ${enters() ? "enter" : ""}`}
                                style={style()}
                              >
                                <RowContent row={row} index={index()} kind={kind()} />
                              </a>
                            )}
                          </Show>
                        </li>
                      );
                    }}
                  </For>
                </ol>

                <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-pad py-2">
                  <p class="text-small text-mute">
                    Showing {formatNumber(rows().length)}
                    <Show when={total() !== null}>
                      {" "}
                      of {formatNumber(total() ?? 0)}
                    </Show>{" "}
                    {kindInfo().label.toLowerCase()}
                  </p>
                  <Show when={nextOffset() !== null}>
                    <Button
                      variant="ghost"
                      size="sm"
                      loading={loadingMore()}
                      onClick={() => void loadMore()}
                      class="text-cobalt hover:bg-prev"
                    >
                      Load more
                    </Button>
                  </Show>
                </div>

                <Show when={moreError() !== null}>
                  <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-pad py-3">
                    <p class="text-small text-down" role="alert">
                      Loading more failed: {moreError()}
                    </p>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void loadMore()}
                    >
                      Retry
                    </Button>
                  </div>
                </Show>

                <div ref={setSentinel} aria-hidden="true" class="h-px" />
              </Show>
            </Show>
          </Show>
        </section>

        <aside class="hidden min-w-0 flex-col gap-gap lg:flex">
          <Card title="In this range">
            <dl class="flex flex-col gap-2.5 text-body">
              <div class="flex items-baseline justify-between gap-3">
                <dt class="text-ink">Plays</dt>
                <dd class="font-mono text-mono-data text-ink">
                  {insights() === null
                    ? "—"
                    : formatNumber(insights()?.totals.listens ?? 0)}
                </dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="text-ink">Tracks</dt>
                <dd class="font-mono text-mono-data text-ink">
                  {insights() === null
                    ? "—"
                    : formatNumber(insights()?.totals.tracks ?? 0)}
                </dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="text-ink">Artists</dt>
                <dd class="font-mono text-mono-data text-ink">
                  {insights() === null
                    ? "—"
                    : formatNumber(insights()?.totals.artists ?? 0)}
                </dd>
              </div>
              <div class="flex items-baseline justify-between gap-3">
                <dt class="text-ink">New this range</dt>
                <dd class="font-mono text-mono-data text-ink">
                  {insights() === null
                    ? "—"
                    : formatNumber(insights()?.totals.newTracks ?? 0)}
                </dd>
              </div>
            </dl>
          </Card>

          <Card title="Sources">
            <div role="radiogroup" aria-label="Top list source" class="flex flex-col gap-3">
              <For each={availableSources()}>
                {(option) => (
                  <label class="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="radio"
                      name="top-source"
                      class="peer sr-only"
                      checked={source() === option.value}
                      onChange={() => setSource(option.value)}
                    />
                    <span
                      aria-hidden="true"
                      class={`mt-0.5 grid size-4 shrink-0 place-items-center rounded-pill border ${
                        source() === option.value
                          ? "border-up bg-up text-white"
                          : "border-line bg-prev"
                      }`}
                    >
                      <Show when={source() === option.value}>
                        <svg
                          class="size-2.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="3"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        >
                          <path d="m20 6-11 11-5-5" />
                        </svg>
                      </Show>
                    </span>
                    <span class="min-w-0">
                      <span
                        class={`block text-body ${
                          source() === option.value
                            ? "font-semibold text-ink"
                            : "text-ink"
                        }`}
                      >
                        {sourceCopy[option.value].label}
                      </span>
                      <span class="block text-small text-mute">
                        {sourceCopy[option.value].description}
                      </span>
                    </span>
                  </label>
                )}
              </For>
            </div>
          </Card>
        </aside>
      </div>

      <Dialog open={helpOpen()} onOpenChange={setHelpOpen}>
        <DialogContent
          title="Keyboard shortcuts"
          description="This page only. Shortcuts pause while you type in a field."
        >
          <dl class="flex flex-col gap-2 text-body">
            <For
              each={[
                ["j / ↓", "Next row"],
                ["k / ↑", "Previous row"],
                ["Enter", "Open the selected row"],
                ["1", "4 weeks"],
                ["2", "6 months"],
                ["3", "1 year (history)"],
                ["4", "All time"],
                ["t", "Switch Tracks / Artists / Albums"],
                ["?", "This help"],
              ]}
            >
              {([keys, description]) => (
                <div class="flex items-baseline justify-between gap-6">
                  <dt>
                    <kbd class="rounded-control border border-line bg-prev px-2 py-0.5 font-mono text-mono-data text-ink">
                      {keys}
                    </kbd>
                  </dt>
                  <dd class="text-right text-mute">{description}</dd>
                </div>
              )}
            </For>
          </dl>
        </DialogContent>
      </Dialog>
    </main>
  );
}