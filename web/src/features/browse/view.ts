import type { ErrorBody } from "../../api/types";
import type { Command } from "../../keymap/bindings";

/** What the board and the list get from the page around them. */
export type ViewProps = {
  query: () => string;
  /** Reports an invalid query (shown under the search box), or null. */
  onQueryError: (error: ErrorBody | null) => void;
  /** Page-level commands the view doesn't handle itself (search, new idea, switch view). */
  onCommand: (command: Command) => void;
};

export type ViewMode = "board" | "list";

// Per-browser conveniences: storage may be unavailable (private windows), in which case the
// choice simply isn't remembered.
function load<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return allowed.find((a) => a === v) ?? fallback;
  } catch {
    return fallback;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; nothing else depends on it.
  }
}

export const loadViewMode = () => load<ViewMode>("quodlibet.view", ["board", "list"], "board");
export const saveViewMode = (mode: ViewMode) => save("quodlibet.view", mode);
