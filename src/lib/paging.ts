import type { StatsRange, TopKind, TopListSource } from "~/api";

/**
 * The Top page's two URL knobs.
 *
 * The kind lives in the path (`/top/tracks`) because it names the page, while
 * the range and the source live in the query string, so a link keeps all three
 * and the browser's back button walks through them. Defaults are omitted from
 * the URL, which keeps the plain address clean.
 */

/** The four ranges the page offers. "4 weeks" is the contract's `30d`. */
export const topRanges = ["30d", "6m", "1y", "all"] as const satisfies
  readonly StatsRange[];

export type TopRange = (typeof topRanges)[number];

/** A view of the top list: the range plus where the rankings come from. */
export interface TopView {
  readonly range: TopRange;
  readonly source: TopListSource;
}

export const defaultTopView: TopView = { range: "30d", source: "history" };

/** A query value only counts when it is the single string the URL wrote. */
const paramValue = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const isTopRange = (value: string): value is TopRange =>
  (topRanges as readonly string[]).includes(value);

const isTopSource = (value: string): value is TopListSource =>
  value === "history" || value === "spotify" || value === "lastfm";

export function parseTopRange(value: unknown): TopRange | undefined {
  const text = paramValue(value);

  return text !== undefined && isTopRange(text) ? text : undefined;
}

export function parseTopSource(value: unknown): TopListSource | undefined {
  const text = paramValue(value);

  return text !== undefined && isTopSource(text) ? text : undefined;
}

/**
 * The view the URL names, or the closest valid one.
 *
 * An unknown or repeated value falls back to its default. A native ranking
 * only has four weeks, six months and all time: a year has no equivalent
 * upstream, so it falls back to the nearest period the service does have
 * rather than silently asking for a different one.
 */
export function normaliseTopView(input: {
  readonly range?: unknown;
  readonly source?: unknown;
}): TopView {
  const source = parseTopSource(input.source) ?? defaultTopView.source;
  const asked = parseTopRange(input.range) ?? defaultTopView.range;
  const range = source !== "history" && asked === "1y" ? "6m" : asked;

  return { range, source };
}

/**
 * The query entries a view writes. A default is `undefined` so the router
 * removes it from the URL instead of spelling it out.
 */
export function topViewParams(view: TopView) {
  return {
    range: view.range === defaultTopView.range ? undefined : view.range,
    source: view.source === defaultTopView.source ? undefined : view.source,
  };
}

/**
 * Whether a single query entry names the expected value. A missing entry
 * matches only the default (`undefined`); a repeated or non-text entry never
 * matches, so the URL is rewritten to one spelling.
 */
const matchesParam = (value: unknown, expected: string | undefined): boolean => {
  if (value === undefined) return expected === undefined;

  return typeof value === "string" && paramValue(value) === expected;
};

/** Whether the URL differs from the view, default spellings included. */
export function topViewNeedsRewrite(
  input: { readonly range?: unknown; readonly source?: unknown },
  view: TopView,
): boolean {
  const params = topViewParams(view);

  return (
    !matchesParam(input.range, params.range) ||
    !matchesParam(input.source, params.source)
  );
}

/** The canonical query string for a view, or "" for the defaults. */
export function topViewSearch(view: TopView): string {
  const params = new URLSearchParams();
  const entries = topViewParams(view);

  if (entries.range !== undefined) params.set("range", entries.range);
  if (entries.source !== undefined) params.set("source", entries.source);

  const search = params.toString();

  return search === "" ? "" : `?${search}`;
}

/** A tab's address: the kind in the path and the current view in the query. */
export function topHref(kind: TopKind, view: TopView): string {
  return `/top/${kind}${topViewSearch(view)}`;
}

/**
 * Whether an in-flight page still belongs to the list's current source.
 *
 * A first page is a fresh object for every range, kind or retry, so a page
 * fetched against a different object is stale: its rows and its failure both
 * belong to a list the user has already left.
 */
export function isCurrentPage<Page>(
  source: Page | null,
  current: Page | null,
): boolean {
  return source !== null && source === current;
}
