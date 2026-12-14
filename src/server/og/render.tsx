import { render } from "@cf-wasm/og";

// A Satori element is an open attribute bag; the parts this module draws are
// typed by `OgNode` below.
/* oxlint-disable quality/no-unsafe-dictionary-type -- Satori element props are open by design */

import { ogFontFamily, ogFonts } from "./fonts";
import {
  artistLine,
  fitDisplayName,
  formatHours,
  formatListens,
  initials,
  periodLabel,
  siteCard,
  type SiteTile,
  type UserCard,
} from "./model";

/**
 * The two 1200x630 share cards, as Satori nodes.
 *
 * The card is a plain object tree rather than JSX because the repository's JSX
 * pragma is Solid's: a `.tsx` compiled with it would produce reactive templates
 * Satori cannot read. Plain nodes also make the tree easy to assert on in a
 * test without loading wasm.
 *
 * Layout follows the P0.1 reference frames: paper ground, logo lockup, then
 * either the site headline and colour tiles or the profile's name, totals and
 * top-artists card. Satori only understands flexbox, so every container that
 * holds more than one child says `display: "flex"` explicitly.
 */

/** Every style value a card uses: Satori has no numbers-as-strings rule. */
export type CardStyle = Readonly<Record<string, string | number>>;

export interface OgNode {
  readonly type: string;
  readonly props: {
    readonly style?: CardStyle;
    readonly children?: string | OgNode | readonly OgNode[];
    /**
     * Satori reads SVG attributes from the element, not from `style`, so the
     * node carries an open attribute bag.
     */
    readonly [prop: string]: unknown;
  };
}

/** The card canvas, repeated in the render options and the root's style. */
export const cardWidth = 1200;
export const cardHeight = 630;

const ink = "#121212";
const mute = "#6F6A61";
const paper = "#F4F1EA";
const white = "#FFFFFF";
const line = "#E4DFD5";
const lilac = "#CBB8FF";

const tileColours = {
  cobalt: { background: "#2F4BFF", foreground: white },
  coral: { background: "#FF6B4A", foreground: ink },
  lilac: { background: lilac, foreground: ink },
  butter: { background: "#FFE27A", foreground: ink },
} as const;

/**
 * Every box is border-box, so a width or `100%` includes its padding. The
 * layouts were drawn that way; Satori 0.64 defaults to content-box, which
 * pushed the right-hand content past the 1200px canvas.
 */
const node = (
  type: string,
  style: CardStyle,
  children?: string | OgNode | readonly OgNode[],
): OgNode => ({ type, props: { style: { boxSizing: "border-box", ...style }, children } });

/**
 * The "Stats, then play" glyph, from `design/logo/logo-glyph.svg`.
 *
 * The source SVG positions the play triangle with a `transform`; Satori's SVG
 * renderer ignores transforms on shapes, so the path below is the same path
 * with its translate baked into the coordinates.
 */
const playPath =
  "M50 30.364c0-3.346 3.167-5.382 5.7-3.709l30.4 19.636c2.533 1.673 2.533 5.745 0 7.418l-30.4 19.636c-2.533 1.673-5.7-.363-5.7-3.709z";

/**
 * An SVG element. Satori reads viewBox, width, fill and path data as element
 * attributes, not CSS, so these nodes cannot go through `node` (which puts
 * everything in `style`).
 */
type SvgProps = Partial<
  Record<"viewBox" | "width" | "height" | "x" | "y" | "rx" | "fill" | "d", string | number>
>;

const svgNode = (
  type: string,
  props: SvgProps,
  children?: readonly OgNode[],
): OgNode => ({ type, props: { ...props, children } });

/** An image element: Satori reads `src` and the size as attributes. */
const imgNode = (
  src: string,
  width: number,
  height: number,
  style: CardStyle,
): OgNode => ({ type: "img", props: { src, width, height, style } });

const glyph = (size: number): OgNode =>
  svgNode("svg", { viewBox: "0 0 100 100", width: size, height: size }, [
    svgNode("rect", { x: 14, y: 52, width: 12, height: 22, rx: 6, fill: "#FF6B4A" }),
    svgNode("rect", { x: 31, y: 38, width: 12, height: 36, rx: 6, fill: "#FFE27A" }),
    svgNode("path", { d: playPath, fill: "#2F4BFF" }),
  ]);

/** The logo lockup: a white tile with the glyph, then a live text wordmark. */
export const logoLockup = (tileSize: number): OgNode => {
  const wordmark = Math.round(tileSize * 0.65);

  return node(
    "div",
    { display: "flex", alignItems: "center" },
    [
      node(
        "div",
        {
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: tileSize,
          height: tileSize,
          borderRadius: Math.round(tileSize * 0.22),
          backgroundColor: white,
          marginRight: Math.round(tileSize * 0.22),
        },
        [glyph(Math.round(tileSize * 0.89))],
      ),
      node(
        "div",
        {
          display: "flex",
          fontSize: wordmark,
          fontWeight: 700,
          letterSpacing: "-0.035em",
          color: ink,
          lineHeight: 1,
        },
        "Spotistats",
      ),
    ],
  );
};

const siteTile = (tile: SiteTile): OgNode => {
  const colours = tileColours[tile.tone];

  return node(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      justifyContent: "center",
      backgroundColor: colours.background,
      color: colours.foreground,
      borderRadius: 8,
      padding: "9px 12px",
      marginRight: 10,
      minWidth: 60,
    },
    [
      node(
        "div",
        {
          display: "flex",
          fontSize: 26,
          fontWeight: 700,
          lineHeight: 1.15,
          letterSpacing: "-0.02em",
          whiteSpace: "nowrap",
        },
        tile.value,
      ),
      node(
        "div",
        {
          display: "flex",
          fontSize: 11,
          lineHeight: 1.2,
          opacity: 0.9,
          whiteSpace: "nowrap",
        },
        tile.label,
      ),
    ],
  );
};

/** `GET /og.png`: the site-wide default card. */
export const siteCardNode = (host: string): OgNode =>
  node(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      backgroundColor: paper,
      padding: "56px 64px",
      fontFamily: ogFontFamily.sans,
      color: ink,
    },
    [
      logoLockup(46),
      node(
        "div",
        {
          display: "flex",
          flexDirection: "column",
          marginTop: 43,
          fontSize: 80,
          lineHeight: 1.02,
          fontWeight: 700,
          letterSpacing: "-0.035em",
        },
        [
          node("div", { display: "flex" }, siteCard.headline[0]),
          node("div", { display: "flex" }, siteCard.headline[1]),
        ],
      ),
      node(
        "div",
        {
          display: "flex",
          width: 760,
          marginTop: 17,
          fontSize: 20,
          lineHeight: 1.4,
          color: mute,
        },
        siteCard.body,
      ),
      node(
        "div",
        {
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
          marginTop: 0,
        },
        [
          node(
            "div",
            { display: "flex" },
            siteCard.tiles.map((tile) => siteTile(tile)),
          ),
          node(
            "div",
            {
              display: "flex",
              fontFamily: ogFontFamily.mono,
              fontSize: 16,
              color: mute,
              paddingBottom: 4,
            },
            host,
          ),
        ],
      ),
    ],
  );

const stat = (value: string, label: string): OgNode =>
  node(
    "div",
    { display: "flex", flexDirection: "column", marginRight: 30 },
    [
      node(
        "div",
        {
          display: "flex",
          fontSize: 38,
          fontWeight: 700,
          lineHeight: 1.05,
          letterSpacing: "-0.035em",
          whiteSpace: "nowrap",
        },
        value,
      ),
      node(
        "div",
        { display: "flex", fontSize: 14, lineHeight: 1.3, color: mute },
        label,
      ),
    ],
  );

const artistRow = (
  index: number,
  artist: { readonly name: string; readonly listens: number },
): OgNode => {
  const row = { display: "flex", alignItems: "center", height: 41 };

  // A hairline between rows only; Satori rejects an undefined shorthand.
  return node(
    "div",
    index > 0 ? { ...row, borderTop: `1px solid ${line}` } : row,
    [
      node(
        "div",
        {
          display: "flex",
          width: 28,
          fontFamily: ogFontFamily.mono,
          fontSize: 12,
          // Lighter than the name, as on the reference card.
          color: "#A39D93",
        },
        `0${index + 1}`,
      ),
      node(
        "div",
        {
          display: "flex",
          flex: 1,
          minWidth: 0,
          fontSize: 16,
          fontWeight: 400,
          letterSpacing: "-0.015em",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        },
        artist.name,
      ),
      node(
        "div",
        {
          display: "flex",
          fontFamily: ogFontFamily.mono,
          fontSize: 13,
          color: mute,
          marginLeft: 12,
        },
        formatListens(artist.listens),
      ),
    ],
  );
};

const topArtistsCard = (artists: readonly { name: string; listens: number }[]) =>
  node(
    "div",
    {
      position: "absolute",
      top: 176,
      right: 64,
      display: "flex",
      flexDirection: "column",
      width: 360,
      height: 278,
      backgroundColor: white,
      borderRadius: 18,
      padding: "24px 25px 12px",
    },
    [
      node(
        "div",
        {
          display: "flex",
          fontFamily: ogFontFamily.mono,
          fontSize: 12,
          letterSpacing: "0.04em",
          color: mute,
        },
        "Top artists",
      ),
      node(
        "div",
        { display: "flex", flexDirection: "column", marginTop: 9 },
        artists.slice(0, 5).map((artist, index) => artistRow(index, artist)),
      ),
    ],
  );

/** `/@username/og.png` and `/api/me/card.png`: one listener's card. */
export const userCardNode = (card: UserCard): OgNode => {
  const name = fitDisplayName(card.displayName);
  const handle = card.username === null
    ? `Spotistats · ${periodLabel(card.period)}`
    : `@${card.username} · ${periodLabel(card.period)}`;
  const artists = card.topArtists?.filter((artist) => artist.listens > 0) ?? [];

  // The owner's chosen picture, else the display name's initials.
  const avatar =
    card.avatarUrl === null
      ? node(
          "div",
          {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: 72,
            height: 72,
            borderRadius: 36,
            backgroundColor: lilac,
            marginTop: 52,
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: "-0.01em",
          },
          initials(card.displayName),
        )
      : imgNode(card.avatarUrl, 72, 72, {
          width: 72,
          height: 72,
          borderRadius: 36,
          objectFit: "cover",
          marginTop: 52,
        });

  const stats =
    card.totals === null
      ? []
      : [
          stat(formatListens(card.totals.listens), "listens"),
          stat(formatHours(card.totals.listeningMs), "hours"),
          stat(String(card.totals.streak), "day streak"),
        ];

  const artistCaption =
    card.topArtists === null || artists.length === 0
      ? []
      : [
          node(
            "div",
            {
              display: "flex",
              marginTop: 1,
              fontSize: 14,
              lineHeight: 1.3,
              color: mute,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              maxWidth: 660,
            },
            artistLine(artists),
          ),
        ];

  return node(
    "div",
    {
      display: "flex",
      flexDirection: "column",
      position: "relative",
      width: "100%",
      height: "100%",
      backgroundColor: paper,
      padding: "122px 64px 0",
      fontFamily: ogFontFamily.sans,
      color: ink,
    },
    [
      logoLockup(42),
      avatar,
      node(
        "div",
        {
          display: "flex",
          marginTop: 14,
          fontSize: name.fontSize,
          lineHeight: 1.06,
          fontWeight: 700,
          letterSpacing: "-0.035em",
          whiteSpace: "nowrap",
          maxWidth: 660,
          overflow: "hidden",
          textOverflow: "ellipsis",
        },
        name.text,
      ),
      node(
        "div",
        {
          display: "flex",
          marginTop: -2,
          fontFamily: ogFontFamily.mono,
          fontSize: 20,
          lineHeight: 1.3,
          color: mute,
        },
        handle,
      ),
      ...(stats.length === 0
        ? []
        : [
            node(
              "div",
              { display: "flex", alignItems: "flex-end", marginTop: 34 },
              stats,
            ),
          ]),
      ...artistCaption,
      ...(artists.length === 0 ? [] : [topArtistsCard(artists)]),
    ],
  );
};

/** Renders one card to PNG bytes, warming Satori's font cache on first use. */
export const renderPng = async (
  card: OgNode,
): Promise<Uint8Array<ArrayBuffer>> => {
  const result = await render(card, {
    width: cardWidth,
    height: cardHeight,
    fonts: ogFonts().map((font) => ({
      name: font.name,
      data: font.data,
      weight: font.weight,
      style: font.style,
    })),
  }).asPng();

  return result.image;
};
