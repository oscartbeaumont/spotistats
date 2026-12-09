# Design

The source of truth is `~/design/spotistats/redesign-directions.pen`:
- board **08b — Tiled, refined**: the app (Overview)
- board **08b — Landing page**: signed-out home
- the boards added in P0.1: every other screen, mobile, logo

PNG exports of every frame live in `docs/redesign/design/` and are named in each task. Implementation agents match these exports; they don't redesign.

## Tokens (`src/styles/tokens.css`, T25)

```css
@theme {
  --color-paper: #F4F1EA;   /* page background */
  --color-surface: #FFFFFF; /* cards */
  --color-ink: #121212;     /* text, dark tiles, primary chart bars */
  --color-mute: #6F6A61;    /* secondary text */
  --color-line: #E4DFD5;    /* hairlines, borders */
  --color-prev: #ECE7DD;    /* previous-period bars, empty tracks */
  --color-cobalt: #2F4BFF;  /* primary action, Listens tile, highlights */
  --color-coral: #FF6B4A;
  --color-lilac: #CBB8FF;
  --color-butter: #FFE27A;
  --color-up: #17784A;   --color-up-bg: #E7F3EC;
  --color-down: #B83A1E; --color-down-bg: #FBE9E4;

  --font-sans: "Schibsted Grotesk", system-ui, sans-serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;

  --radius-tile: 18px;   /* tiles, cards, now playing */
  --radius-control: 8px; /* buttons, inputs, segmented */
  --radius-pill: 999px;

  --space-gap: 16px;     /* between cards, both axes */
  --space-pad: 20px;     /* inside cards and tiles */
  --space-page: 32px;    /* desktop page margin; 16px under 768px */
}
```

Text on colour tiles: white on cobalt, ink on coral, lilac and butter. These are the only pairings allowed; all pass WCAG AA at the sizes used. Self-host both fonts (fontsource packages or files in `public/fonts`), `font-display: swap`, and preload the 400 and 700 weights of Schibsted Grotesk.

Type scale (desktop / mobile): display 84/44 (landing), headline 58/34 (page sentence), h2 52/32, tile value 36/30, card title 15/15, body 15/15, small 13/13, mono data 12/12. Headlines use 700 with `letter-spacing: -0.035em`.

## Logo

**Mark: "Stats, then play"** (option H in the Pen file, board **P0.1 — Logo, final (H)**). Two rising bars, coral then butter, lead into a cobalt play triangle: your numbers building up to the next listen. Exported assets are in `design/logo/`; the board overview is `design/logo-board.png`.

### Construction

The glyph is drawn on a 100×100 grid:

| Part | Position (x, y) | Size (w × h) | Fill |
|---|---|---|---|
| Bar 1 | 14, 52 | 12 × 22, fully rounded ends | coral `#FF6B4A` |
| Bar 2 | 31, 38 | 12 × 36, fully rounded ends | butter `#FFE27A` |
| Play | 50, 26 | 38 × 48, rounded-corner triangle (path in `logo-glyph.svg`) | cobalt `#2F4BFF` |

The bottoms of both bars and the triangle sit on the same baseline (y = 74).

### Usage

- **Standalone (favicon, avatar fallback, app tile):** the glyph sits on a **paper** tile (`#F4F1EA`) with 22% corner radius, so it reads on light and dark browser tabs. At favicon sizes the glyph fills about 89% of the tile.
- **Lockup:** a 52px tile (white tile on paper, paper tile on ink) + 14px gap + the wordmark "Spotistats" in Schibsted Grotesk 700, 38px, letter-spacing −1.4px. In the app, render the wordmark as **live text** next to an inline SVG glyph, not as an image, so it stays crisp and themable.
- **One colour:** ink glyph on light backgrounds (`logo-glyph-mono.svg`), or a white glyph on an ink tile (`logo-lockup-mono.svg`). Use it for print, watermarks and places where colour isn't allowed.
- **Minimum size:** 16px for the tiled glyph, 20px for the bare glyph, 120px wide for the lockup.
- **Clear space:** at least half the tile width around a lockup.
- **Don't:** recolour the parts, reorder the bars, put the bare (untiled) coloured glyph on cobalt or coral, add Spotify green, or draw the play triangle without its rounded corners.

## Grid

- Desktop: 4 equal columns, 16px gaps, 32px page margins, content max 1376px.
- Each card spans whole columns: the Overview headline spans 3 and Now playing 1; Daily listens spans 3 and Hours 1; Top tracks spans 3 and Top artists 1.
- Tablet (768 to 1199): 2 columns. Now playing sits under the headline at full width, tiles are 2×2, chart cards stack.
- Mobile (<768): 1 column with 16px margins, tiles in a 2×2 grid of compact tiles, and tables turned into lists. Sticky bottom tab bar (Overview, Top, Library, Settings) with a mini Now playing bar above it when something is playing. The top bar keeps only the wordmark and avatar. Every touch target is at least 44px. Respect `env(safe-area-inset-bottom)`.

## Components (T25)

| Component | Notes |
|---|---|
| `Tile` | Colour KPI tile: label, delta chip, value (Schibsted 700), sub text, sparkline. Props: `tone: 'cobalt'|'coral'|'lilac'|'butter'`. |
| `Card` | White, radius 18, padding 20, title row (title left, action right). |
| `Segmented` | Range control (Week, 30 days, 6 months, Year, All time, Custom). The active pill is ink with white text and moves with a View Transition name. |
| `Delta` | Mono chip: `+12.4%` up colours, `−3.0%` down colours, neutral for non-comparisons. |
| `Sparkline`, `Bars` | Flex-based bar charts (no chart library). Bars grow from the baseline with `transform: scaleY` (see Motion). |
| `NowPlayingCard` | Ink card: live label + `via <Service>` chip, cover, title, artist + plays this month, progress with times. |
| `ServiceIcon` | Neutral glyphs in a circle. **No streaming-service logos** in the main UI; service names are text. Brand marks appear only where a provider's terms require them (sign-in buttons, YouTube attribution). |
| `ProgressBar`, `JobProgress` | Determinate bar plus phase label; animated (see Motion). |
| `Sheet` | Mobile bottom sheet for menus and dialogs, from ui-sdk if available. |
| `Toast` | ui-sdk toast; job finished, copied link, errors. |
| `Skeleton` | Shimmer blocks shaped like the final content (never spinners for page loads). |

## Screens

| Screen | Reference | Notes |
|---|---|---|
| Landing | `landing-desktop.png`, `landing-mobile.png` | Service pills read flags (enabled → *Available*, disabled → *Planned*). |
| Sign in | `signin-*.png` | One button per enabled service, last-used first; the relogin notice from ARCHITECTURE §5. |
| Overview | `overview-desktop.png` (08b), `overview-mobile.png` | Sentence headline generated from stats (T29 has the copy rules). |
| Top music | `top-*.png` | Tracks/Artists/Albums tabs, range, source selector ("Your history", "Spotify's ranking", "Last.fm's ranking"). |
| Library | `library-*.png` | Sections: Transfer, Back up, Restore, Import history, Export plays, Recent jobs. |
| Transfer wizard | `transfer-*.png` | Steps: from → what → to → options → start. |
| Job page | `job-progress-*.png`, `job-review-*.png`, `job-results-*.png` | Live progress, review list, results. |
| Settings | `settings-*.png` | Profile and username, Connections, Data and deletion. |
| Disconnect dialog | `disconnect-dialog.png` | Keep history (default) / delete plays from this source. |
| Merge accounts | `merge-*.png` | |
| Public profile | `profile-public-*.png` | `/@username`. |
| Share card | `og-card-user.png`, `og-card-site.png` | 1200x630. |
| Story | `story-*.png` | Restyled with tiles; keep the existing story logic. |
| Legal, 404 | `legal-*.png`, `404-*.png` | |
| Logo | `logo/`, `logo-board.png` | **Done.** See Logo above. |

## Motion

The aim is that Spotistats feels alive: things arrive, respond and settle. Motion is never decoration that slows someone down.

### Principles

1. **CSS first.** Transitions and keyframes on `transform` and `opacity` only. No animating `width`, `height`, `top` or `left`.
2. **View Transitions** for page changes and for moving the active pill between tabs and segments.
3. **Motion (motion.dev) only where CSS can't**: spring physics on drag and dismiss of mobile sheets, `animate()` for number tweens that must be interruptible, and layout animation of the review list when rows resolve.
4. **Reduced motion:** with `prefers-reduced-motion: reduce`, there are no transforms or view transitions; only opacity fades of 120ms or less; numbers jump straight to their final values.
5. **Interruptible:** a new range selection retargets in-flight animations; nothing queues.

### Tokens

```css
--ease-out: cubic-bezier(.2, .8, .2, 1);
--ease-in-out: cubic-bezier(.6, 0, .2, 1);
--dur-press: 100ms;  --dur-hover: 160ms;  --dur-enter: 280ms;  --dur-page: 320ms;  --dur-chart: 600ms;
--stagger: 40ms;
```

`src/lib/motion.ts` already exists. Extend it with `prefersReducedMotion()`, `stagger(i)` and a `tween(from, to, onUpdate)` built on Motion's `animate`.

### Catalogue

| Where | What |
|---|---|
| Page load | Sections fade up 8px in order (`--stagger`) using `@starting-style`; tiles enter first, then charts, then lists. |
| Numbers | Tile values count up from 0 on first load (reuse `AnimatedNumber`), and tween from the old to the new value on range change (300ms). |
| Bars | Grow from the baseline with `scaleY` 0→1, 12ms stagger left to right; on range change they retarget to new heights. The highlighted bar pulses once. |
| Sparklines | Same as bars, faster (400ms). |
| Hover (pointer devices only) | Tiles and cards lift `translateY(-2px)` with a soft shadow; table rows tint `--color-prev`; links underline-slide. |
| Press | Buttons and tiles `scale(.97)` for `--dur-press`. |
| Page change | `document.startViewTransition`: the old page fades out with 4px down, the new page fades in with 8px up; the top bar and tab bar stay put (`view-transition-name: app-chrome`). |
| Nav pill | The active tab background is one element with `view-transition-name: nav-pill`, so it slides between tabs. Same for `Segmented`. |
| Now playing | Equaliser icon bars animate while playing (CSS keyframes, paused when not playing); the progress bar moves linearly; track changes cross-fade the cover and text. |
| Job progress | The bar eases to each new value; matched tracks stream into the list with a fade-up; the phase label cross-fades. On success the summary tiles pop in with a spring (Motion, scale .96→1). |
| Review list | Resolving a row collapses it out with a layout animation (Motion) and the counters tick. |
| Toasts | Slide up from the bottom on mobile and the top-right on desktop; swipe to dismiss. |
| Mobile sheet | Drag to dismiss with spring physics (Motion), with the backdrop opacity tied to the drag. |
| Skeletons | Shimmer at 1.2s, replaced by content with a 160ms cross-fade (no layout shift: skeletons match final sizes). |
| Landing | Hero tiles drift into place on load (staggered); the bento cards fade up as they enter the viewport (`animation-timeline: view()` with an IntersectionObserver fallback). |

Every animation needs a reduced-motion check in its task's QA scenario.

## Content rules

- Sentence headlines are generated from stats and must stay short enough to fit two lines at 58px in three columns: at most about 60 characters. T29 lists the templates and fallbacks.
- Never say "Spotify" where the service could be any. Use "your music service", or the actual service name when only one is connected.
- Empty states always say what will appear and how to get it ("Turn on history to start your first chart").