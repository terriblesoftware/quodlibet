// Pure cursor arithmetic shared by list-like machines.
import type { Command } from "../keymap/bindings";

export type CursorCommand = Extract<
  Command,
  | "cursor.down"
  | "cursor.up"
  | "cursor.first"
  | "cursor.last"
  | "cursor.halfPageDown"
  | "cursor.halfPageUp"
>;

export function clampIndex(i: number, len: number): number {
  return len === 0 ? 0 : Math.max(0, Math.min(i, len - 1));
}

export function moveCursor(
  i: number,
  len: number,
  cmd: CursorCommand,
  count: number,
  page: number,
): number {
  switch (cmd) {
    case "cursor.down":
      return clampIndex(i + count, len);
    case "cursor.up":
      return clampIndex(i - count, len);
    case "cursor.first":
      // Like Helix's `5gg`: a count jumps to that (1-based) line.
      return clampIndex(count > 1 ? count - 1 : 0, len);
    case "cursor.last":
      return clampIndex(len - 1, len);
    case "cursor.halfPageDown":
      return clampIndex(i + Math.max(1, Math.floor(page / 2)) * count, len);
    case "cursor.halfPageUp":
      return clampIndex(i - Math.max(1, Math.floor(page / 2)) * count, len);
  }
}
