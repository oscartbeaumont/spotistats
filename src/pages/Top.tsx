import { useLocation, useNavigate, useSearchParams } from "@solidjs/router";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@ui-sdk/solid/select";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
  untrack,
} from "solid-js";

import type {
  ListeningInsights,
  TopKind,
  TopListSource,
  TopPage,
} from "~/api";
import { capture } from "~/client/analytics";
import { api, apiFailureMessage } from "~/client/api";
import { useSession } from "~/client/session";
import { ArtistCover } from "~/components/ArtistCover";
import { CoverImage } from "~/components/CoverImage";
import { motionTokens, prefersReducedMotion, staggerStyle } from "~/lib/motion";
import {
  isCurrentPage,
  normaliseTopView,
  topHref,
  topViewNeedsRewrite,
  topViewParams,
  type TopRange,
  type TopView,
} from "~/lib/paging";
import {
  createShortcut,
  isEditableShortcutTarget,
  shortcutBlocked,
} from "~/lib/shortcut";
import { externalHref } from "~/lib/url";
import {
  offsetForPage,
  pageForIndex,
  pagesForWindow,
  topRowHeight,
  virtualWindow,
} from "~/lib/virtualList";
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

/** How close the footer has to be before the next page is fetched. */
const prefetchMargin = "900px 0px";

/** Rows rendered above and below the viewport in the virtualised history list. */
const overscan = 5;

/** How far below the viewport the append-mode prefetch keeps filling. */
const prefetchDistance = 1_400;

/** Date-ranged rankings refresh quietly while the page stays open. */
const dataRefreshIntervalMs = 300_000;

const kinds = [
  { kind: "tracks", label: "Tracks", heading: "Track" },
  { kind: "artists", label: "Artists", heading: "Artist" },
  { kind: "albums", label: "Albums", heading: "Album" },
] as const satisfies ReadonlyArray<{
  kind: TopKind;
  label: string;
  heading: string;
}>;

/** The reference's four ranges. "4 weeks" is the contract's `30d`. */
const ranges = [
  { value: "30d", label: "4 weeks" },
  { value: "6m", label: "6 months" },
  { value: "1y", label: "1 year" },
  { value: "all", label: "All time" },
] as const satisfies ReadonlyArray<{ value: TopRange; label: string }>;

const sourceCopy: Record<
  TopListSource,
  { label: string; long: string; short: string }
> = {
  history: {
    label: "Your history",
    long: "Ranked from every play Spotistats has recorded for you. Spotify and Last.fm rankings are worked out by those services.",
    short: "Ranked from every play Spotistats has recorded.",
  },
  spotify: {
    label: "Spotify's ranking",
    long: "Spotify's own ranking for your account. It can include listening from before you joined Spotistats.",
    short: "Spotify's own ranking for your account.",
  },
  lastfm: {
    label: "Last.fm's ranking",
    long: "Last.fm's ranking from all your scrobbles, including ones from before you joined Spotistats.",
    short: "Last.fm's ranking from all your scrobbles.",
  },
};

const numberFormat = new Intl.NumberFormat("en");
const formatNumber = (value: number) => numberFormat.format(value);

const rowId = (index: number) => `top-row-${index}`;

/** The period a range names, for the page's copy. */
const rangeName = (range: TopRange): string => {
  switch (range) {
    case "6m":
      return "the last 6 months";
    case "1y":
      return "the last year";
    case "all":
      return "all time";
    default:
      return "the last 4 weeks";
  }
};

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
  /** The resolved artist portrait, when one arrived after the row did. */
  imageUrl: () => string | null;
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
      <Show
        when={props.kind === "artists"}
        fallback={
          <CoverImage
            src={props.imageUrl()}
            alt=""
            class="h-10 w-10 rounded-control bg-prev object-cover"
          />
        }
      >
        <ArtistCover
          src={props.imageUrl()}
          name={props.row.name}
          size="md"
        />
      </Show>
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

/**
 * Every row is exactly one `topRowHeight` tall. The virtual list measures the
 * scrollbar in whole rows, so a row that grew would put every row after it out
 * of place; the content is centred inside the fixed height instead.
 */
/**
 * A row the browser has reserved space for but the page has not arrived yet.
 * It is the same height as a real row, so filling it never moves the reader's
 * scroll position. The first slot of a page that failed carries the retry, so
 * the message appears where the gap is rather than in a footer far away.
 */
function RowPlaceholder(props: {
  index: number;
  total: number;
  failed: boolean;
  onRetry: () => void;
}) {
  if (props.failed) {
    const first = props.index + 1;
    const last = Math.min(props.index + pageSize, props.total);

    return (
      <li class="border-b border-line last:border-b-0">
        <div class="flex h-[4.25rem] items-center justify-between gap-3 px-pad text-small">
          <span class="text-mute">
            {first === last
              ? `Row ${first} didn't load.`
              : `Rows ${first} to ${last} didn't load.`}
          </span>
          <Button variant="secondary" size="sm" onClick={props.onRetry}>
            Retry
          </Button>
        </div>
      </li>
    );
  }

  return (
    <li aria-hidden="true" class="border-b border-line last:border-b-0">
      <div class={rowClass}>
        <Skeleton class="h-3.5 w-5" />
        <Skeleton class="h-10 w-10 rounded-control" />
        <div class="min-w-0">
          <Skeleton class="h-[22px] w-48 max-w-full" />
          <Skeleton class="mt-0.5 h-[19px] w-32 max-w-full" />
        </div>
        <Skeleton class="ml-auto h-3.5 w-8" />
        <Skeleton class="hidden h-3.5 w-16 md:block" />
        <Skeleton class="h-4 w-4 justify-self-end" />
      </div>
    </li>
  );
}

const rowClass =
  "grid h-[4.25rem] w-full grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_auto_1rem] items-center gap-3 px-pad text-left no-underline md:grid-cols-[1.25rem_2.5rem_minmax(0,1fr)_4rem_7rem_1rem]";

const kindTabClass = (current: boolean) =>
  `relative inline-flex min-h-11 items-center px-1.5 text-body no-underline transition-colors duration-[var(--dur-hover)] md:px-3 ${
    current
      ? "font-semibold text-ink after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:bg-ink md:after:inset-x-3"
      : "text-mute hover:text-ink"
  }`;

/**
 * Top music (T30).
 *
 * Tracks, artists and albums from the plays we kept, or from Spotify's and
 * Last.fm's own rankings, which also cover listening from before Spotistats.
 *
 * The kind is the path; the range and source are the query string, so a link
 * carries the whole view and the back button walks through it. Switching tabs
 * keeps the page frame and the current rows in place while the next list
 * arrives, so a change reads as an update rather than a reload.
 */
export default function TopMusicPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const session = useSession();

  /**
   * `range` and `source` live in the URL. The router's proxy is reactive, so
   * back and forward move the page without a second source of truth to sync.
   */
  const [searchParams, setSearchParams] = useSearchParams<{
    range?: string;
    source?: string;
  }>();

  const kind = () => kindFromPath(location.pathname);
  const kindInfo = () =>
    kinds.find((candidate) => candidate.kind === kind()) ?? kinds[0];

  /**
   * The list's rows by absolute position. A known total reserves every slot up
   * front, so the scrollbar describes the whole ranking and a row that has not
   * arrived is a placeholder rather than missing space. A source without a
   * total appends, and only ever holds what it has read.
   */
  const [slots, setSlots] = createSignal<readonly (TopRow | null)[]>([]);
  const [total, setTotal] = createSignal<number | null>(null);
  const [nextOffset, setNextOffset] = createSignal<number | null>(null);
  const [loadedCount, setLoadedCount] = createSignal(0);
  const [windowRange, setWindowRange] = createSignal({ start: 0, end: pageSize });
  const [failedPages, setFailedPages] = createSignal<ReadonlySet<number>>(
    new Set(),
  );
  const [fetchingPages, setFetchingPages] = createSignal(0);
  /** Artist portraits resolved after the row arrived, by name. */
  const [imageOverrides, setImageOverrides] = createSignal<
    ReadonlyMap<string, string>
  >(new Map());
  const [insights, setInsights] = createSignal<ListeningInsights | null>(null);
  const [insightsBusy, setInsightsBusy] = createSignal(false);
  const [settledOnce, setSettledOnce] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [firstError, setFirstError] = createSignal<string | null>(null);
  const [moreError, setMoreError] = createSignal<string | null>(null);
  const [firstPageCount, setFirstPageCount] = createSignal(0);
  const [listCycle, setListCycle] = createSignal(0);
  const [active, setActive] = createSignal(-1);
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [sentinel, setSentinel] = createSignal<HTMLDivElement | null>(null);

  /** The request currently on screen; a page fetched for another is stale. */
  let current: { kind: TopKind; range: TopRange; source: TopListSource } | null =
    null;

  /** Pages already filled, and pages being fetched, for the current request. */
  let loadedPages = new Set<number>();
  let pagePromises = new Map<number, Promise<void>>();

  /** Artist names already asked about, so a miss is not asked for again. */
  let imageRequests = new Set<string>();

  /** The last range the rail loaded, so changing source does not refetch it. */
  let insightsToken = 0;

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

  /**
   * The URL's view, corrected: unknown values fall back, a native ranking has
   * no year, and a source this account cannot read becomes history. The effect
   * below writes those corrections back, so a shared link always lands on the
   * list it names.
   */
  const view = createMemo<TopView>(() => {
    const named = normaliseTopView({
      range: searchParams.range,
      source: searchParams.source,
    });

    return availableSources().some((option) => option.value === named.source)
      ? named
      : normaliseTopView({ range: named.range, source: "history" });
  });

  const range = () => view().range;
  const source = () => view().source;

  const loadFirst = async (request: {
    readonly kind: TopKind;
    readonly range: TopRange;
    readonly source: TopListSource;
  }) => {
    current = request;
    const token = current;

    // A new list starts clean: no pages, no portraits and no failed ranges
    // from the one the reader just left.
    loadedPages = new Set();
    pagePromises = new Map();
    imageRequests = new Set();

    setBusy(true);
    setFirstError(null);
    setMoreError(null);
    setLoadingMore(false);
    setActive(-1);
    setFailedPages(new Set<number>());
    setFetchingPages(0);
    setImageOverrides(new Map());
    setSlots([]);
    setTotal(null);
    setNextOffset(null);
    setLoadedCount(0);
    setWindowRange({ start: 0, end: pageSize });

    try {
      const page = await api.top(token.kind, {
        range: token.range,
        source: token.source,
        limit: pageSize,
        offset: 0,
      });

      if (!isCurrentPage(token, current)) return;

      // A replacement after the first paint fades in as a list; the genuine
      // first page keeps its row-by-row entrance. The counts are written
      // before the rows so the new rows read the right values.
      setFirstPageCount(page.rows.length);

      if (settledOnce()) setListCycle((cycle) => cycle + 1);

      loadedPages.add(0);

      if (page.total === null) {
        // A service ranking does not know its length, so it appends as it
        // reads and the footer keeps the explicit Load more control.
        setSlots(page.rows);
        setNextOffset(page.nextOffset);
      } else {
        // A history ranking knows its length: reserve one slot per row so the
        // native scrollbar describes the whole list and can be dragged to any
        // part of it. Pages fill their slots as they arrive.
        const reserved = Array.from(
          { length: page.total },
          (): TopRow | null => null,
        );

        page.rows.forEach((row, index) => {
          if (index < reserved.length) reserved[index] = row;
        });

        setSlots(reserved);
        setTotal(page.total);
      }

      setLoadedCount(page.rows.length);
      setSettledOnce(true);
    } catch (error) {
      if (!isCurrentPage(token, current)) return;

      setFirstError(apiFailureMessage(error));
      setSettledOnce(true);
    } finally {
      if (isCurrentPage(token, current)) setBusy(false);
    }
  };

  /**
   * Reads one page of a list whose length is known and fills its slots.
   * A page is fetched at most once at a time; a jump that needs the same page
   * twice shares the request. Failures are recorded per page so the gap can
   * offer its own retry.
   */
  const ensurePage = (page: number, retry = false): Promise<void> => {
    const request = current;
    const totalNow = total();
    const offset = totalNow === null ? null : offsetForPage(page, pageSize, totalNow);

    if (request === null || offset === null || loadedPages.has(page)) {
      return Promise.resolve();
    }

    // A page that failed is not retried by scrolling: the gap offers its own
    // button, so a footer that moves in and out cannot hammer a failing read.
    if (!retry && failedPages().has(page)) return Promise.resolve();

    const pending = pagePromises.get(page);

    if (pending !== undefined) return pending;

    setFetchingPages((count) => count + 1);

    const next = (async () => {
      try {
        const result = await api.top(request.kind, {
          range: request.range,
          source: request.source,
          limit: pageSize,
          offset,
        });

        if (!isCurrentPage(request, current)) return;

        loadedPages.add(page);

        setSlots((previous) => {
          const filled = previous.slice();

          result.rows.forEach((row, index) => {
            const slot = offset + index;

            if (slot < filled.length) filled[slot] = row;
          });

          return filled;
        });

        setLoadedCount((count) => count + result.rows.length);
        setFailedPages((previous) => {
          if (!previous.has(page)) return previous;

          const cleared = new Set(previous);

          cleared.delete(page);

          return cleared;
        });
      } catch {
        if (!isCurrentPage(request, current)) return;

        setFailedPages((previous) => new Set<number>(previous).add(page));
      } finally {
        pagePromises.delete(page);

        if (isCurrentPage(request, current)) {
          setFetchingPages((count) => Math.max(0, count - 1));
        }
      }
    })();

    pagePromises.set(page, next);

    return next;
  };

  /** Fills the row window the viewport shows, plus one page below it. */
  const updateWindow = () => {
    const totalNow = total();
    const element = listFrame;

    if (totalNow === null || totalNow === 0 || element === undefined) return;

    const bounds = element.getBoundingClientRect();
    const range = virtualWindow({
      scrollTop: window.scrollY,
      viewportHeight: window.innerHeight,
      listTop: bounds.top + window.scrollY,
      rowHeight: topRowHeight,
      total: totalNow,
      overscan,
    });

    setWindowRange((previous) =>
      previous.start === range.start && previous.end === range.end
        ? previous
        : range,
    );

    const pages = pagesForWindow(
      { start: range.start, end: Math.min(totalNow, range.end + pageSize) },
      pageSize,
    );

    for (const page of pages) void ensurePage(page);
  };

  const loadMore = async (auto = false) => {
    const request = current;
    const offset = nextOffset();

    if (
      request === null ||
      offset === null ||
      total() !== null ||
      busy() ||
      loadingMore()
    ) {
      return;
    }

    // A prefetch that failed stands down until the button retries, so a footer
    // that scrolls in and out cannot hammer a failing endpoint.
    if (auto && moreError() !== null) return;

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

      setSlots((previous) => [...previous, ...page.rows]);
      setLoadedCount((count) => count + page.rows.length);
      setNextOffset(page.nextOffset);
    } catch (error) {
      if (!isCurrentPage(request, current)) return;

      setMoreError(apiFailureMessage(error));
    } finally {
      if (isCurrentPage(request, current)) setLoadingMore(false);
    }
  };

  // The URL corrections happen with a replace, so an invalid link does not add
  // a history entry. Comparing values rather than writing unconditionally is
  // what keeps this from looping after the rewrite.
  createEffect(
    () => ({
      view: view(),
      range: searchParams.range,
      source: searchParams.source,
    }),
    (value) => {
      if (!topViewNeedsRewrite(value, value.view)) return;

      setSearchParams(topViewParams(value.view), { replace: true });
    },
  );

  // One request per distinct kind/range/source. The key is a string so a
  // query change the view does not use (an unrelated parameter) cannot refetch
  // the list, and a back/forward step into the same view does not repeat it.
  const requestKey = createMemo(() => `${kind()}|${range()}|${source()}`);

  createEffect(
    () => requestKey(),
    (key) => {
      const [nextKind, nextRange, nextSource] = key.split("|") as [
        TopKind,
        TopRange,
        TopListSource,
      ];

      // One event per list the person opens. A tab, range or source change is
      // a new view; reloading the same view is not.
      capture("top_viewed", {
        kind: nextKind,
        range: nextRange,
        source: nextSource,
      });

      void loadFirst({
        kind: nextKind,
        range: nextRange,
        source: nextSource,
      });
    },
  );

  // The rail depends only on the range. It keeps its last figures while a new
  // range loads, so a source or tab change does not flash an empty card.
  const rangeKey = createMemo(() => range());

  createEffect(
    () => rangeKey(),
    (value) => {
      const token = ++insightsToken;

      setInsightsBusy(true);

      void api
        .insights({ range: value })
        .then((next) => {
          if (token === insightsToken) setInsights(next);
        })
        .catch(() => {
          // The rail is secondary: a failed read must not blank a list that
          // loaded fine, but it must not leave the previous range's figures
          // sitting under the new range's title either.
          if (token === insightsToken) setInsights(null);
        })
        .finally(() => {
          if (token === insightsToken) setInsightsBusy(false);
        });
    },
  );

  let prefetching = false;

  /**
   * Fills an append-mode list while its footer is within reach. A single page
   * per intersection is not enough: after a page lands the footer often sits
   * still inside the margin, and the observer has no new entry to fire, so the
   * reader waits at the bottom. The loop keeps reading until the next page
   * would land off-screen.
   */
  const prefetchAhead = async () => {
    if (prefetching) return;

    prefetching = true;

    try {
      for (let pass = 0; pass < 4; pass += 1) {
        const node = sentinel();

        if (node === null || nextOffset() === null) return;
        if (busy() || loadingMore() || moreError() !== null) return;

        const distance = node.getBoundingClientRect().top - window.innerHeight;

        if (distance > prefetchDistance) return;

        await loadMore(true);
      }
    } finally {
      prefetching = false;
    }
  };

  // The append-mode prefetch. The explicit Load more button stays as the
  // keyboard and no-observer path.
  createEffect(
    () => sentinel(),
    (node) => {
      if (node === null || typeof IntersectionObserver === "undefined") return;

      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            void prefetchAhead();
          }
        },
        { rootMargin: prefetchMargin },
      );

      observer.observe(node);

      return () => observer.disconnect();
    },
  );

  // A known-total list keeps the scrollbar honest with spacers and renders only
  // the rows around the viewport. Its pages are fetched from the scroll
  // position, so dragging the scrollbar jumps straight to a part of the list
  // that was never read: the row window is already reserved, and the page it
  // lands on fills in.
  createEffect(
    () => total(),
    (totalNow) => {
      if (totalNow === null) return;

      let frame = 0;
      const schedule = () => {
        if (frame !== 0) return;

        frame = requestAnimationFrame(() => {
          frame = 0;
          updateWindow();
        });
      };

      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
      schedule();

      return () => {
        window.removeEventListener("scroll", schedule);
        window.removeEventListener("resize", schedule);

        if (frame !== 0) cancelAnimationFrame(frame);
      };
    },
  );

  /**
   * Asks for real artist portraits for the history rows that are loaded. The
   * rows already carry stored artwork as a cover, so a miss or a failure just
   * leaves that in place; the request never blocks the list.
   */
  const resolvePortraits = async () => {
    if (kind() !== "artists" || source() !== "history") return;

    const request = current;

    if (request === null) return;

    const names: string[] = [];
    const known = imageOverrides();

    for (const row of slots()) {
      if (row === null || row.type !== "artist") continue;
      if (imageRequests.has(row.name) || known.has(row.name)) continue;

      imageRequests.add(row.name);
      names.push(row.name);

      if (names.length >= 50) break;
    }

    if (names.length === 0) return;

    try {
      const result = await api.artistImages({ names });

      if (!isCurrentPage(request, current)) return;

      setImageOverrides((previous) => {
        const next = new Map(previous);

        for (const image of result.images) next.set(image.name, image.imageUrl);

        return next;
      });
    } catch {
      // The stored artwork stands; a missing portrait is not an error worth
      // showing, and the names may be asked about again after the next change.
      for (const name of names) imageRequests.delete(name);
    }
  };

  createEffect(
    () => [kind(), source(), slots()] as const,
    () => {
      void resolvePortraits();
    },
  );

  let listFrame: HTMLOListElement | undefined;

  // A replaced first page fades in over the rows that were already there. The
  // very first page uses its row entrance instead, so nothing animates twice.
  createEffect(
    () => listCycle(),
    (cycle) => {
      if (cycle === 0 || prefersReducedMotion()) return;

      // The rows land in the same update; the next frame has the list they
      // were rendered into, including a list that was not mounted before.
      requestAnimationFrame(() => {
        const element = listFrame;

        if (element === undefined || !element.isConnected) return;

        element.animate([{ opacity: 0.35 }, { opacity: 1 }], {
          duration: motionTokens.enter,
          easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
        });
      });
    },
  );

  /** How many rows the list has, whether already read or still reserved. */
  const rowCount = () => total() ?? slots().length;

  /** The absolute row numbers to render: a window, or everything appended. */
  const renderIndices = createMemo(() => {
    const totalNow = total();

    if (totalNow === null) return slots().map((_, index) => index);

    const { start, end } = windowRange();
    const indices: number[] = [];

    for (let index = start; index < Math.min(end, totalNow); index += 1) {
      indices.push(index);
    }

    return indices;
  });

  const imageFor = (row: TopRow): string | null =>
    row.type === "artist"
      ? (imageOverrides().get(row.name) ?? row.imageUrl)
      : row.imageUrl;

  const showSkeleton = () =>
    firstError() === null && loadedCount() === 0 && (busy() || !settledOnce());

  /** Brings a row into view, reading its page first when it is still a gap. */
  const revealRow = (index: number) => {
    const totalNow = total();

    if (totalNow === null) {
      document
        .getElementById(rowId(index))
        ?.scrollIntoView({ block: "nearest" });
      document.getElementById(rowId(index))?.focus();

      return;
    }

    const element = listFrame;

    if (element !== undefined) {
      const top =
        element.getBoundingClientRect().top +
        window.scrollY +
        index * topRowHeight;
      const viewTop = window.scrollY;
      const viewBottom = viewTop + window.innerHeight;

      if (top < viewTop + 96) {
        window.scrollTo({ top: Math.max(0, top - 120), behavior: "smooth" });
      } else if (top + topRowHeight > viewBottom - 48) {
        window.scrollTo({
          top: top - window.innerHeight + topRowHeight + 96,
          behavior: "smooth",
        });
      }
    }

    void ensurePage(pageForIndex(index, pageSize)).then(() => {
      // The row may still be one render behind: the smooth scroll and the
      // page fill both land over the next frames. Try a few before giving up,
      // so a key held down never loses focus.
      const focus = (attempt: number) => {
        requestAnimationFrame(() => {
          const row = document.getElementById(rowId(index));

          if (row !== null) {
            row.focus();
            return;
          }

          if (attempt < 3) focus(attempt + 1);
        });
      };

      focus(0);
    });
  };

  const move = (delta: number) => {
    const count = rowCount();

    if (count === 0) return;

    const next =
      active() < 0 ? 0 : Math.max(0, Math.min(count - 1, active() + delta));

    setActive(next);
    revealRow(next);
  };

  const openActive = () => {
    const row = slots()[active()];
    const href = externalHref(row?.externalUrl);

    if (href !== undefined) {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  };

  /**
   * The keyboard cycles kinds through the same address a tab link uses. The
   * layout leaves a move inside `/top/` to the router, so the mounted page
   * updates in place instead of running a page-level view transition.
   */
  const showKind = (next: TopKind) => {
    if (next === kind()) return;

    navigate(topHref(next, view()));
  };

  const cycleKind = () => {
    const index = kinds.findIndex((candidate) => candidate.kind === kind());
    const next = kinds[(index + 1) % kinds.length] ?? kinds[0];

    showKind(next.kind);
  };

  const chooseRange = (value: TopRange) => {
    const next = normaliseTopView({ range: value, source: source() });

    // A native ranking has no year; the control is disabled, and a shortcut
    // asking anyway must not silently show a different period.
    if (next.range !== value || value === range()) return;

    setSearchParams(topViewParams(next));
  };

  const chooseSource = (value: TopListSource) => {
    const next = normaliseTopView({ range: range(), source: value });

    if (next.range === range() && next.source === source()) return;

    setSearchParams(topViewParams(next));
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
  shortcut(["4"], () => chooseRange("all"));
  shortcut(["t"], () => cycleKind());

  /**
   * Refreshes the pages already read, in place, so a long-open ranking picks
   * up new plays without resetting the reader's scroll or loaded pages.
   */
  const refreshLoaded = async () => {
    const request = current;

    if (request === null || busy()) return;

    const totalNow = total();
    const offsets =
      totalNow === null
        ? Array.from(
            { length: Math.ceil(slots().length / pageSize) },
            (_, index) => index * pageSize,
          )
        : [...loadedPages].map((page) => page * pageSize);

    for (const offset of offsets) {
      try {
        const page = await api.top(request.kind, {
          range: request.range,
          source: request.source,
          limit: pageSize,
          offset,
        });

        if (!isCurrentPage(request, current)) return;

        setSlots((previous) => {
          const filled = previous.slice();

          page.rows.forEach((row, index) => {
            const slot = offset + index;

            if (slot < filled.length) filled[slot] = row;
          });

          return filled;
        });
      } catch {
        // A background refresh is best effort; the visible list stands.
        return;
      }
    }

    void api
      .insights({ range: request.range })
      .then(setInsights)
      .catch(() => {
        // The rail keeps its last figures rather than blanking on a refresh.
      });
  };

  onSettled(() => {
    const listener = helpListener(() => setHelpOpen(true));

    window.addEventListener("keydown", listener);

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshLoaded();
    }, dataRefreshIntervalMs);

    return () => {
      window.removeEventListener("keydown", listener);
      window.clearInterval(timer);
    };
  });

  const noun = () => kindInfo().label.toLowerCase();
  const shortCopy = () => sourceCopy[source()].short;
  const longCopy = () => sourceCopy[source()].long;

  const period = () =>
    range() === "all" ? "of all time" : `in ${rangeName(range())}`;

  const intro = () =>
    source() === "history"
      ? `Your most-played ${noun()} ${period()}.`
      : `${sourceCopy[source()].label} of your top ${noun()} ${period()}.`;

  const emptyTitle = () =>
    source() === "history"
      ? `No ${noun()} ${period()} yet.`
      : `${sourceCopy[source()].label} has no ${noun()} ${period()}.`;

  const emptyBody = () => {
    if (source() !== "history") {
      return "Try a longer range, or switch to Your history.";
    }

    return "Try a longer range. If history is off, turn it on in Connections.";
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
          <p class="mt-2 text-body text-mute">{intro()}</p>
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
        <nav aria-label="Top music kind" class="-mb-px flex flex-wrap gap-1">
          <For each={kinds}>
            {(item) => (
              <a
                href={topHref(item.kind, view())}
                aria-current={kind() === item.kind ? "page" : undefined}
                class={kindTabClass(kind() === item.kind)}
              >
                {item.label}
              </a>
            )}
          </For>
        </nav>

        <div class="flex w-full min-w-0 flex-col items-stretch pb-1 min-[360px]:w-36 min-[360px]:shrink-0 min-[360px]:items-end sm:max-w-48 md:w-48">
          <Select
            items={availableSources()}
            value={source()}
            onValueChange={(value) => {
              if (value !== null) chooseSource(value);
            }}
          >
            <SelectTrigger
              aria-label="Source of the rankings"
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

      <p class="mt-3 flex flex-wrap items-baseline gap-x-2 text-small text-mute">
        <span class="md:hidden">{shortCopy()}</span>
        <span class="hidden md:inline">{longCopy()}</span>
        <Show when={busy() && settledOnce()}>
          <span role="status" class="text-mute">
            Updating…
          </span>
        </Show>
      </p>

      <div class="mt-6 grid gap-gap lg:grid-cols-4">
        <section
          aria-label={`Top ${noun()}`}
          aria-busy={busy() || fetchingPages() > 0 ? "true" : "false"}
          class="min-w-0 overflow-hidden rounded-tile bg-surface lg:col-span-3"
        >
          <Show
            when={!showSkeleton()}
            fallback={
              // Shaped like the loaded card: the same column grid, twelve
              // rows at the real row height, and the counting footer, so the
              // list does not jump when the data replaces it. Only the genuine
              // first load shows this; later changes keep the rows in place.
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
                when={loadedCount() > 0}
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

                <ol
                  ref={(element: HTMLOListElement) => {
                    listFrame = element;
                  }}
                  class={`list-none transition-opacity duration-[var(--dur-hover)] ${busy() ? "opacity-55" : ""}`}
                >
                  {/* A known total reserves the rows above and below the
                      window, so the document stays as tall as the whole list
                      and the native scrollbar can be dragged anywhere. */}
                  <Show when={total() !== null && windowRange().start > 0}>
                    <li
                      aria-hidden="true"
                      class="list-none"
                      style={{
                        height: `${windowRange().start * topRowHeight}px`,
                      }}
                    />
                  </Show>

                  <For each={renderIndices()}>
                    {(index) => {
                      const row = () => slots()[index] ?? null;

                      return (
                        <Show
                          when={row()}
                          fallback={
                            <RowPlaceholder
                              index={index - (index % pageSize)}
                              total={total() ?? 0}
                              failed={
                                failedPages().has(
                                  pageForIndex(index, pageSize),
                                ) &&
                                index ===
                                  Math.max(
                                    windowRange().start,
                                    index - (index % pageSize),
                                  )
                              }
                              onRetry={() =>
                                void ensurePage(
                                  pageForIndex(index, pageSize),
                                  true,
                                )
                              }
                            />
                          }
                        >
                          {(value) => {
                            // Captured when the row is created: only the
                            // genuine first page staggers, and a replacement
                            // crossfades as a list instead of re-running the
                            // entrance.
                            const enters = untrack(
                              () =>
                                listCycle() === 0 &&
                                index < firstPageCount(),
                            );
                            const style = () =>
                              enters ? staggerStyle(index) : undefined;
                            // A stored URL is upstream data, not a safe link:
                            // only an http(s) one gets a link and an open
                            // action.
                            const href = () =>
                              externalHref(value().externalUrl);
                            const label = () => {
                              const service = value().service;

                              return href() === undefined
                                ? undefined
                                : `Open ${value().name}${
                                    service === null
                                      ? ""
                                      : ` in ${serviceLabel(service)}`
                                  } (opens in a new tab)`;
                            };

                            return (
                              <li class="border-b border-line last:border-b-0">
                                <Show
                                  when={href()}
                                  fallback={
                                    <div
                                      id={rowId(index)}
                                      tabindex="-1"
                                      class={`${rowClass} outline-none focus:bg-prev ${enters ? "enter" : ""}`}
                                      style={style()}
                                    >
                                      <RowContent
                                        row={value()}
                                        index={index}
                                        kind={kind()}
                                        imageUrl={() => imageFor(value())}
                                      />
                                    </div>
                                  }
                                >
                                  {(url) => (
                                    <a
                                      id={rowId(index)}
                                      href={url()}
                                      target="_blank"
                                      rel="noreferrer"
                                      aria-label={label()}
                                      tabindex="-1"
                                      data-shortcut-row
                                      class={`${rowClass} outline-none transition-colors duration-[var(--dur-hover)] hover:bg-prev focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt ${enters ? "enter" : ""}`}
                                      style={style()}
                                    >
                                      <RowContent
                                        row={value()}
                                        index={index}
                                        kind={kind()}
                                        imageUrl={() => imageFor(value())}
                                      />
                                    </a>
                                  )}
                                </Show>
                              </li>
                            );
                          }}
                        </Show>
                      );
                    }}
                  </For>

                  <Show
                    when={
                      total() !== null &&
                      windowRange().end < (total() ?? 0)
                    }
                  >
                    <li
                      aria-hidden="true"
                      class="list-none"
                      style={{
                        height: `${((total() ?? 0) - windowRange().end) * topRowHeight}px`,
                      }}
                    />
                  </Show>
                </ol>

                <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-pad py-2">
                  <p class="text-small text-mute">
                    Showing {formatNumber(loadedCount())}
                    <Show when={total() !== null}>
                      {" "}
                      of {formatNumber(total() ?? 0)}
                    </Show>{" "}
                    {noun()}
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

                <Show when={total() === null && moreError() !== null}>
                  <div class="flex flex-wrap items-center justify-between gap-2 border-t border-line px-pad py-3">
                    <p class="text-small text-down" role="alert">
                      Couldn't load more: {moreError()}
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

                {/* An append-mode list needs the footer sentinel; a
                    known-total list fetches from the scroll position. */}
                <Show when={total() === null}>
                  <div ref={setSentinel} aria-hidden="true" class="h-px" />
                </Show>
              </Show>
            </Show>
          </Show>
        </section>

        <aside class="hidden min-w-0 flex-col gap-gap lg:flex">
          <Card
            title={
              source() === "history" ? "In this range" : "Your history in this range"
            }
          >
            <dl
              aria-busy={insightsBusy() ? "true" : "false"}
              class={`flex flex-col gap-2.5 text-body transition-opacity duration-[var(--dur-hover)] ${insightsBusy() ? "opacity-55" : ""}`}
            >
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
                <dt class="text-ink">New tracks</dt>
                <dd class="font-mono text-mono-data text-ink">
                  {insights() === null
                    ? "—"
                    : formatNumber(insights()?.totals.newTracks ?? 0)}
                </dd>
              </div>
            </dl>
          </Card>
        </aside>
      </div>

      <Dialog open={helpOpen()} onOpenChange={setHelpOpen}>
        <DialogContent
          title="Keyboard shortcuts"
          description="Shortcuts for this page. They're off while you type in a field."
        >
          <dl class="flex flex-col gap-2 text-body">
            <For
              each={[
                ["j / ↓", "Next row"],
                ["k / ↑", "Previous row"],
                ["Enter", "Open the selected row"],
                ["1", "4 weeks"],
                ["2", "6 months"],
                ["3", "1 year (Your history only)"],
                ["4", "All time"],
                ["t", "Next tab: Tracks, Artists, Albums"],
                ["?", "Show this help"],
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
