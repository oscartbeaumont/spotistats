import { Option, Schema } from "effect";

/**
 * The rebuild announcement.
 *
 * `ANNOUNCEMENT` is a Worker var, so the middleware publishes it at
 * `announcementPath` and the banner reads it after hydration. Both the server
 * render and the first client render leave the banner out, so hydration never
 * sees two shapes.
 */

/** Where the middleware publishes the current announcement. */
export const announcementPath = "/announcement.json";

/** The shape the page expects back; anything else hides the banner. */
export const AnnouncementBody = Schema.Struct({ announcement: Schema.String });

const decodeAnnouncementBody = Schema.decodeUnknownOption(AnnouncementBody);

/** The published text, or `null` when the response is not the expected shape. */
export function readAnnouncementBody(body: unknown): string | null {
  return Option.getOrNull(decodeAnnouncementBody(body))?.announcement ?? null;
}

/** Where a browser remembers the announcement text it dismissed. */
export const announcementDismissedKey = "ss-announcement-dismissed";

/**
 * The announcement to show, given what the middleware published and what this
 * browser dismissed.
 *
 * The dismissed value is the text itself, so changing the announcement shows it
 * again to everyone instead of being hidden by the previous one's dismissal.
 */
export function announcementToShow(
  published: string | null | undefined,
  dismissed: string | null,
): string {
  const text = (published ?? "").trim();

  return text === "" || text === dismissed ? "" : text;
}