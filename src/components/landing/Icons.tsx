import type { JSX } from "@solidjs/web";

/**
 * The landing page's line icons: geometric strokes on the 24px grid, drawn in
 * `currentColor` so a card's tone decides the ink. They are decoration beside a
 * label, so every call site marks them `aria-hidden`.
 */

type IconProps = { class?: string };

function Svg(props: IconProps & { children: JSX.Element }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={props.class ?? "size-5"}
    >
      {props.children}
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-4"}>
      <path d="m5 12.5 4.2 4.2L19 6.8" />
    </Svg>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-4"}>
      <path d="M4 12h15" />
      <path d="m13 5 7 7-7 7" />
    </Svg>
  );
}

export function PlayIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" class={props.class ?? "size-6"}>
      <path d="M8.2 5.4c0-1.2 1.3-1.9 2.3-1.3l8.6 5.9c.9.6.9 1.9 0 2.5l-8.6 5.9c-1 .7-2.3-.1-2.3-1.3z" fill="currentColor" />
    </svg>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M12 3 5 6v5.5c0 4.2 2.9 7.9 7 9.5 4.1-1.6 7-5.3 7-9.5V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </Svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M4 7h16" />
      <path d="M9 7V4.8A.8.8 0 0 1 9.8 4h4.4a.8.8 0 0 1 .8.8V7" />
      <path d="M6.5 7 7.4 20a1 1 0 0 0 1 .9h7.2a1 1 0 0 0 1-.9L17.5 7" />
      <path d="M10 11v5.5M14 11v5.5" />
    </Svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M12 4v11" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M5 20h14" />
    </Svg>
  );
}

export function CodeIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="m8.5 8-4 4 4 4" />
      <path d="m15.5 8 4 4-4 4" />
      <path d="m13.5 5-3 14" />
    </Svg>
  );
}

export function ClockIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-6"}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Svg>
  );
}

export function SparkIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-6"}>
      <path d="M12 3v4M12 17v4M4.5 12h4M15.5 12h4M6.7 6.7l2.8 2.8M14.5 14.5l2.8 2.8M17.3 6.7l-2.8 2.8M9.5 14.5l-2.8 2.8" />
    </Svg>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.7 1.7" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7" />
    </Svg>
  );
}
