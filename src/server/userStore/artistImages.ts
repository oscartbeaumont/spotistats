import { externalHref } from "~/lib/url";

import { isServiceId, type ServiceId } from "../services/model";
import type { Sql } from "./sql";

/**
 * Artist portraits, cached beside the rest of an account's history.
 *
 * A history play carries the artists' display names but no portrait: the
 * provider's artist object only exists when a sync also saw the artist. These
 * two reads close that gap without a migration. `artistImages` reads the
 * cross-reference the store already keeps, and `rememberArtistImages` fills a
 * missing portrait once a catalog lookup has found one.
 *
 * Both are bounded so a page can ask for its visible artists only: at most 50
 * names in, at most 50 updates out. They are deliberately not generic CRUD:
 * nothing here inserts a row, so a lookup for an artist the store never saw
 * cannot invent a cross-reference.
 */

/** The most names one read accepts, matching the API's page bound. */
export const maxArtistImageNames = 50;

/** The most characters one artist name may carry. */
export const maxArtistImageNameLength = 200;

/** One stored artist ref, with its portrait when the store has one. */
export interface ArtistImageSource {
  readonly name: string;
  readonly service: ServiceId;
  readonly externalId: string;
  readonly imageUrl: string | null;
}

/** A portrait found upstream, ready to fill its stored row. */
export interface ArtistImageUpdate {
  readonly service: ServiceId;
  readonly externalId: string;
  readonly imageUrl: string;
}

type ArtistImageRow = {
  name: string;
  service: string;
  externalId: string;
  imageUrl: string | null;
};

/** A trimmed, de-duplicated name list inside the query's bound. */
const boundedNames = (names: readonly string[]): readonly string[] => {
  const unique = new Map<string, string>();

  for (const raw of names) {
    const name = raw.trim();

    if (name === "" || name.length > maxArtistImageNameLength) continue;

    const key = name.toLowerCase();

    if (!unique.has(key)) unique.set(key, name);
  }

  return [...unique.values()].slice(0, maxArtistImageNames);
};

/**
 * One row per stored artist ref whose name matches, case and surrounding
 * whitespace aside.
 *
 * A row is offered when it has a usable portrait or a provider id: an image
 * with no id is still worth showing, and an id with no image is exactly what
 * a catalog lookup needs. Names come from different providers, so the match
 * normalises them the same way the stats queries do.
 */
export const artistImages = (
  sql: Sql,
  names: readonly string[],
): readonly ArtistImageSource[] => {
  const bounded = boundedNames(names);

  if (bounded.length === 0) return [];

  // The bound parameter is normalised by SQLite too, so a name with
  // non-ASCII casing cannot match on one side only.
  const placeholders = bounded.map(() => "lower(trim(?))").join(", ");
  const rows = sql.exec<ArtistImageRow>(
    `select
       name,
       service,
       external_id as externalId,
       image_url as imageUrl
     from artist_sources
     where lower(trim(name)) in (${placeholders})`,
    ...bounded,
  );

  return rows.flatMap((row): ArtistImageSource[] => {
    // A stored service this build does not know cannot be used for a lookup
    // or written back, so its row is not offered.
    if (!isServiceId(row.service)) return [];

    const imageUrl = externalHref(row.imageUrl) ?? null;
    const externalId = row.externalId.trim();

    if (imageUrl === null && externalId === "") return [];

    return [
      {
        name: row.name,
        service: row.service,
        externalId: row.externalId,
        imageUrl,
      },
    ];
  });
};

/**
 * Fills a missing portrait on rows already in the cross-reference.
 *
 * The update is conditional on `image_url is null`, so a stored portrait is
 * never replaced by a later lookup and the first answer wins. Only the pairs
 * the caller names are touched; nothing is inserted.
 */
export const rememberArtistImages = (
  sql: Sql,
  images: readonly ArtistImageUpdate[],
): void => {
  const unique = new Map<string, ArtistImageUpdate>();

  for (const image of images) {
    const externalId = image.externalId.trim();
    const imageUrl = externalHref(image.imageUrl);

    if (externalId === "" || imageUrl === undefined) continue;

    const key = `${image.service}\u0000${externalId}`;

    if (!unique.has(key)) {
      unique.set(key, {
        service: image.service,
        externalId,
        imageUrl,
      });
    }

    if (unique.size >= maxArtistImageNames) break;
  }

  if (unique.size === 0) return;

  sql.transaction(() => {
    for (const image of unique.values()) {
      sql.exec(
        `update artist_sources set image_url = ?
         where service = ? and external_id = ? and image_url is null`,
        image.imageUrl,
        image.service,
        image.externalId,
      );
    }
  });
};
