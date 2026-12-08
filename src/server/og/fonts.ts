import jetBrainsMonoMedium from "./fonts/JetBrainsMono-Medium.ttf?inline";
import schibstedGroteskBold from "./fonts/SchibstedGrotesk-Bold.ttf?inline";
import schibstedGroteskRegular from "./fonts/SchibstedGrotesk-Regular.ttf?inline";

import { decodeBase64 } from "../base64";

/**
 * The fonts the share cards draw with, bundled as TTF.
 *
 * Satori needs the bytes, not a `@font-face` URL, and a Worker cannot read
 * from disk. The `?inline` imports turn each file into a base64 data URL at
 * build time, so the Worker carries its fonts with it and an image render never
 * waits on a network fetch. Decoding happens once per isolate.
 */

export interface OgFont {
  readonly name: string;
  readonly data: ArrayBuffer;
  readonly weight: 400 | 500 | 700;
  readonly style: "normal";
}

/**
 * The bytes after a data URL's comma. The imports above are compiled to
 * `data:font/ttf;base64,...`. A missing comma yields an empty font rather than
 * an exception: this is a build-time constant, and the route's existing 502
 * path reports a broken bundle without a throw at module initialisation.
 */
const decode = (dataUrl: string): ArrayBuffer => {
  const comma = dataUrl.indexOf(",");
  const payload = comma < 0 ? "" : dataUrl.slice(comma + 1);

  return decodeBase64(payload).buffer;
};

/** Schibsted Grotesk is the card's sans; JetBrains Mono labels the lists. */
export const ogFontFamily = {
  sans: "Schibsted Grotesk",
  mono: "JetBrains Mono",
} as const;

let cached: readonly OgFont[] | null = null;

/** The font list Satori takes in `render(..., { fonts })`. */
export const ogFonts = (): readonly OgFont[] => {
  cached ??= [
    {
      name: ogFontFamily.sans,
      data: decode(schibstedGroteskRegular),
      weight: 400,
      style: "normal",
    },
    {
      name: ogFontFamily.sans,
      data: decode(schibstedGroteskBold),
      weight: 700,
      style: "normal",
    },
    {
      name: ogFontFamily.mono,
      data: decode(jetBrainsMonoMedium),
      weight: 500,
      style: "normal",
    },
  ];

  return cached;
};
