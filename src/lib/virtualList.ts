/**
 * The Top list's virtual window.
 *
 * The list can hold thousands of rows, so only the rows around the viewport
 * are rendered while spacer rows keep the document's scroll height honest.
 * That is what lets the native scrollbar represent the whole list and the
 * reader jump anywhere in it; the data for the window is fetched as it moves.
 *
 * The maths is pure so the boundaries are testable without a DOM.
 */

/**
 * Every row renders at this height, including its one-pixel divider, so a
 * spacer is exactly as tall as a row. The content area is 68px.
 */
export const topRowHeight = 69;

/** Rows rendered above and below the viewport, so a fast scroll is covered. */
const defaultOverscan = 5;

export interface RowWindow {
  /** First rendered row. */
  readonly start: number;
  /** One past the last rendered row. */
  readonly end: number;
}

/** The rendered row range for a scroll position inside a list of `total` rows. */
export function virtualWindow(input: {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  /** The list's top edge in document coordinates. */
  readonly listTop: number;
  readonly rowHeight?: number;
  readonly total: number;
  readonly overscan?: number;
}): RowWindow {
  const total = Math.max(0, Math.trunc(input.total));
  const rowHeight =
    input.rowHeight === undefined || input.rowHeight <= 0
      ? topRowHeight
      : input.rowHeight;
  const overscan = Math.max(0, Math.trunc(input.overscan ?? defaultOverscan));

  if (total === 0) return { start: 0, end: 0 };

  // How far the viewport has scrolled into the list. Before the list reaches
  // the top of the screen this is negative, and the first rows are the ones on
  // screen rather than rows that would sit above it.
  const intoList = Math.max(0, input.scrollTop - input.listTop);
  const first = Math.floor(intoList / rowHeight);
  const visible = Math.max(0, input.viewportHeight);
  const last = Math.ceil((intoList + visible) / rowHeight);

  const start = Math.min(total, Math.max(0, first - overscan));
  const end = Math.min(total, Math.max(start, last + overscan));

  return { start, end };
}

/** The pages a row window needs, in order. */
export function pagesForWindow(
  window: RowWindow,
  pageSize: number,
): number[] {
  if (window.end <= window.start || pageSize <= 0) return [];

  const first = Math.floor(window.start / pageSize);
  const last = Math.floor((window.end - 1) / pageSize);
  const pages: number[] = [];

  for (let page = first; page <= last; page += 1) pages.push(page);

  return pages;
}

/** The page that holds a row. */
export function pageForIndex(index: number, pageSize: number): number {
  return Math.floor(Math.max(0, index) / pageSize);
}

/**
 * The offset of the first row a page would show, or null when the page starts
 * past the end of a known list.
 */
export function offsetForPage(
  page: number,
  pageSize: number,
  total: number | null,
): number | null {
  if (page < 0) return null;

  const offset = page * pageSize;

  return total !== null && offset >= total ? null : offset;
}
