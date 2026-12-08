import type { JSX } from "@solidjs/web";

/**
 * The few glyphs the transfer flow draws itself.
 *
 * Every one is a 24-grid stroke icon that inherits the text colour, matching
 * the icons the app shell and landing page use.
 */

const stroke = {
  fill: "none",
  stroke: "currentColor",
  "stroke-width": "1.8",
  "stroke-linecap": "round",
  "stroke-linejoin": "round",
  "aria-hidden": "true",
} as const;

const iconClass = (extra?: string): string => `size-4 shrink-0 ${extra ?? ""}`;

export function CheckIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="m20 6-11 11-5-5" />
    </svg>
  );
}

export function ArrowRightIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M4 12h15" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  );
}

export function ArrowLeftIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M20 12H5" />
      <path d="m11 6-6 6 6 6" />
    </svg>
  );
}

export function PlusIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

export function SearchIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

export function UploadIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M12 16V4" />
      <path d="m7 9 5-5 5 5" />
      <path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
    </svg>
  );
}

export function DownloadIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M12 4v12" />
      <path d="m7 11 5 5 5-5" />
      <path d="M4 20h16" />
    </svg>
  );
}

export function QuestionIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.7-2.5 2-2.5 3.6" />
      <path d="M12 17.4h.01" />
    </svg>
  );
}

export function WarnIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v5" />
      <path d="M12 16.4h.01" />
    </svg>
  );
}

export function ClockIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

export function FileIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function RetryIcon(props: { class?: string }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" class={iconClass(props.class)} {...stroke}>
      <path d="M4 12a8 8 0 1 0 2.6-5.9" />
      <path d="M4 4v5h5" />
    </svg>
  );
}
