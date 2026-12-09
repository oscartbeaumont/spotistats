import { onSettled } from "solid-js";

/** Keyboard shortcuts without an external dependency. */

export function isEditableShortcutTarget(event: KeyboardEvent | null) {
  const target = event?.target;

  if (!(target instanceof HTMLElement)) return false;

  return (
    target.isContentEditable ||
    ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)
  );
}

/** Controls that activate themselves when focused and Enter or Space is pressed. */
const NATIVE_ACTIVATION_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="link"]',
  '[role="menuitem"]',
  '[role="tab"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
].join(", ");

/** The part of an element the decision needs, without requiring a DOM. */
interface ActivationControl {
  hasAttribute: (name: string) => boolean;
}

interface ShortcutTarget extends EventTarget {
  closest?: (
    selector: string,
  ) => ActivationControl | null | undefined;
}

/**
 * Whether the focused control will handle this key itself.
 *
 * Enter and Space activate focused native controls, so a window-level shortcut
 * for them would hijack the control the user aimed at. A list row's primary
 * control opts back in with `data-shortcut-row` so the row shortcuts still work
 * while it is focused. `ShortcutTarget` is structural rather than
 * `instanceof HTMLElement` so the decision stays testable without a DOM.
 */
export function hasNativeActivation(event: {
  readonly key: string;
  readonly target: ShortcutTarget | null;
}) {
  if (event.key !== "Enter" && event.key !== " ") return false;

  const control = event.target?.closest?.(NATIVE_ACTIVATION_SELECTOR);

  if (!control) return false;

  return !control.hasAttribute("data-shortcut-row");
}

/** Containers that own the keyboard while focus is inside them. */
const SHORTCUT_SCOPE_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
].join(", ");

/**
 * Whether a window-level shortcut must stand down for this key.
 *
 * A closer handler may already have claimed the key, and a dialog, listbox or
 * menu owns the keyboard while focus is inside it: "2" picks an option there,
 * it does not change the page's range. The "?" listener uses the same check,
 * so the help cannot open on top of a menu.
 */
export function shortcutBlocked(event: {
  readonly defaultPrevented?: boolean;
  readonly target: ShortcutTarget | null;
}): boolean {
  if (event.defaultPrevented === true) return true;

  const scope = event.target?.closest?.(SHORTCUT_SCOPE_SELECTOR);

  return scope !== undefined && scope !== null;
}

const matches = (keys: ReadonlyArray<string>, event: KeyboardEvent) => {
  let alt = false;
  let control = false;
  let shift = false;
  let meta = false;
  const plain: string[] = [];

  for (const key of keys) {
    switch (key.toLowerCase()) {
      case "alt":
        alt = true;
        break;
      case "control":
      case "ctrl":
        control = true;
        break;
      case "shift":
        shift = true;
        break;
      case "meta":
      case "cmd":
        meta = true;
        break;
      default:
        plain.push(key);
        break;
    }
  }

  if (plain.length !== 1) return false;

  if (
    alt !== event.altKey ||
    control !== event.ctrlKey ||
    shift !== event.shiftKey ||
    meta !== event.metaKey
  ) {
    return false;
  }

  const key = plain[0];

  return key !== undefined && key.toLowerCase() === event.key.toLowerCase();
};

export function createShortcut(
  keys: ReadonlyArray<string>,
  handler: (event: KeyboardEvent) => void,
  options?: {
    preventDefault?: boolean;
    allowEditable?: boolean;
    /** Lets the page switch its shortcuts off while a dialog is open. */
    enabled?: () => boolean;
  },
) {
  const listener = (event: KeyboardEvent) => {
    // Ignore OS auto-repeat; the shortcut fires once per press.
    if (event.repeat) return;

    if (options?.enabled?.() === false) return;

    // A dialog, menu or a handler closer to the focus has the key first.
    if (shortcutBlocked(event)) return;

    // Check the target before calling preventDefault, or a keystroke in an
    // input would be swallowed before the handler can bail out.
    if (!options?.allowEditable && isEditableShortcutTarget(event)) return;

    if (!matches(keys, event)) return;

    // Let a focused control's own Enter/Space activation win over the list
    // shortcut; otherwise a focused Retry button would open the selected row.
    if (hasNativeActivation(event)) return;

    if (options?.preventDefault !== false) event.preventDefault();
    handler(event);
  };

  onSettled(() => {
    window.addEventListener("keydown", listener);

    return () => window.removeEventListener("keydown", listener);
  });
}
