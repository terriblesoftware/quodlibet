// Normalized key names: printable characters as themselves ("j", "G", "?", "/"), named keys
// as their KeyboardEvent.key ("Enter", "Escape", "ArrowDown"), space as "Space", and Ctrl
// combinations as "C-<key>" ("C-d"). Alt/Meta combinations are left to the browser.
export type Key = string;

export function keyFromEvent(e: KeyboardEvent): Key | null {
  if (e.isComposing || e.metaKey || e.altKey) return null;
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return null;
  const base = e.key === " " ? "Space" : e.key;
  return e.ctrlKey ? `C-${base.length === 1 ? base.toLowerCase() : base}` : base;
}

/** Whether keyboard events from this element belong to text entry rather than the app. */
export function isTextEntry(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "range", "submit", "reset", "file"].includes(el.type);
  }
  return false;
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowDown: "↓",
  ArrowUp: "↑",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
};

/** Renders a key sequence for help text: "gg", "Ctrl-d", "Space t". */
export function displayKeys(keys: readonly Key[]): string {
  return keys
    .map((k) => {
      if (k.startsWith("C-")) return `Ctrl-${k.slice(2)}`;
      return KEY_NAMES[k] ?? k;
    })
    .join(keys.some((k) => k.length > 1) ? " " : "");
}
