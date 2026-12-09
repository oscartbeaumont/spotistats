import type { ServiceId } from "~/api";
import { externalHref } from "~/lib/url";

/**
 * How a row on the Overview opens its item in a music service.
 *
 * The store often knows a canonical link for a track (the service it was
 * imported from). Any other connected service can still be offered, because
 * every provider has a search URL; the row then falls back to a search for the
 * item's title and artists instead of a specific result.
 */

/** A stored artist page on one provider. */
export interface OpenInLink {
  readonly service: ServiceId;
  readonly url: string;
}

export interface OpenInItem {
  readonly kind: "track" | "artist";
  readonly name: string;
  readonly artistNames?: string | null;
  /** The provider the item's `externalUrl` belongs to, when known. */
  readonly service?: ServiceId | null;
  readonly externalUrl?: string | null;
  /** Direct pages per provider; a match beats `externalUrl` and a search. */
  readonly links?: readonly OpenInLink[] | null;
}

export interface OpenInTarget {
  readonly service: ServiceId;
  readonly url: string;
}

/** The service order the rest of the app uses (ARCHITECTURE §6). */
const serviceOrder: readonly ServiceId[] = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
];

const searchBuilders: Record<ServiceId, (query: string) => string> = {
  spotify: (query) => `https://open.spotify.com/search/${query}`,
  "apple-music": (query) => `https://music.apple.com/search?term=${query}`,
  "youtube-music": (query) => `https://music.youtube.com/search?q=${query}`,
  lastfm: (query) => `https://www.last.fm/search?q=${query}`,
  soundcloud: (query) => `https://soundcloud.com/search?q=${query}`,
};

/** The words a provider's search should receive. A track adds its artists. */
export function openInQuery(item: OpenInItem): string {
  if (item.kind === "artist") return item.name.trim();

  return [item.name, item.artistNames ?? ""]
    .flatMap((part) => {
      const trimmed = part.trim();

      return trimmed.length > 0 ? [trimmed] : [];
    })
    .join(" ");
}

/** A search URL for one provider, or undefined when there is nothing to search. */
export function serviceSearchUrl(
  service: ServiceId,
  query: string,
): string | undefined {
  const trimmed = query.trim();

  if (trimmed.length === 0) return undefined;

  return searchBuilders[service](encodeURIComponent(trimmed));
}

/** Connected services in the app's order, without duplicates. */
function orderedServices(
  services: readonly ServiceId[],
): readonly ServiceId[] {
  const present = new Set(services);

  return serviceOrder.filter((service) => present.has(service));
}

/**
 * Every connected service this item can open in, in the app's order.
 *
 * A direct link for the service is preferred when stored, then the item's own
 * result URL when it belongs to that service, then a search. Every candidate
 * must be a safe http(s) link, so a Spotify result is never offered as an
 * Apple Music link and a `javascript:` URL never leaves the page.
 */
export function openInTargets(
  item: OpenInItem,
  services: readonly ServiceId[],
): readonly OpenInTarget[] {
  const query = openInQuery(item);
  const direct = new Map<ServiceId, string>();

  for (const link of item.links ?? []) {
    const url = externalHref(link.url);

    if (url !== undefined && !direct.has(link.service)) {
      direct.set(link.service, url);
    }
  }

  return orderedServices(services).flatMap((service) => {
    const ownUrl =
      item.service === service ? externalHref(item.externalUrl) : undefined;
    const url =
      direct.get(service) ?? ownUrl ?? serviceSearchUrl(service, query);

    return url === undefined ? [] : [{ service, url }];
  });
}

/**
 * The link a row uses when exactly one service is connected. With more than
 * one the row opens a menu instead, and with none it is not clickable.
 */
export function singleOpenInUrl(
  item: OpenInItem,
  services: readonly ServiceId[],
): string | undefined {
  const targets = openInTargets(item, services);

  return targets.length === 1 ? targets[0]?.url : undefined;
}
