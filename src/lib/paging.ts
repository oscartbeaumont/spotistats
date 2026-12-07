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
