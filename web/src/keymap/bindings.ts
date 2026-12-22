// The single source of truth for keyboard bindings. They follow Helix: counts come first
// (`5j`), `gg` goes to the start and `ge` to the end. The `?` help overlay is generated from
// this table, and tests check it for ambiguous prefixes.
import type { Key } from "./keys";

export type Command =
  | "cursor.down"
  | "cursor.up"
  | "cursor.first"
  | "cursor.last"
  | "cursor.halfPageDown"
  | "cursor.halfPageUp"
  | "cursor.left"
  | "cursor.right"
  | "view.toggle"
  | "open"
  | "back"
  | "move.left"
  | "move.right"
  | "word.next"
  | "word.end"
  | "word.prev"
  | "WORD.next"
  | "WORD.end"
  | "WORD.prev"
  | "line.start"
  | "line.end"
  | "select.line"
  | "select.collapse"
  | "mode.select"
  | "edit.delete"
  | "edit.change"
  | "edit.yank"
  | "edit.pasteAfter"
  | "edit.pasteBefore"
  | "history.undo"
  | "history.redo"
  | "escape"
  | "insert.lineStart"
  | "insert.lineEnd"
  | "insert.start"
  | "insert.end"
  | "insert.below"
  | "insert.above"
  | "activate"
  | "search.focus"
  | "idea.new"
  | "idea.delete"
  | "tags.edit"
  | "help.toggle"
  | "settings.open"
  | "trash.open"
  | "trash.restore"
  | "trash.empty"
  | "record"
  | "confirm"
  | "cancel";

/** `modal` has no bindings: pushing it disables every key of the page under a dialog. */
export type Context =
  | "global"
  | "browse"
  | "board"
  | "idea"
  | "viewer"
  | "line"
  | "settings"
  | "trash"
  | "confirm"
  | "modal";

export type Binding = {
  readonly keys: readonly Key[];
  readonly command: Command;
  readonly help: string;
};

const b = (keys: string | readonly Key[], command: Command, help: string): Binding => ({
  keys: typeof keys === "string" ? [...keys] : keys,
  command,
  help,
});

export const BINDINGS: Readonly<Record<Context, readonly Binding[]>> = {
  global: [
    b("?", "help.toggle", "Toggle this help"),
    b("gs", "settings.open", "Settings"),
    b("gt", "trash.open", "Trash"),
  ],
  board: [
    b("h", "cursor.left", "Card to the left"),
    b(["ArrowLeft"], "cursor.left", "Card to the left"),
    b("j", "cursor.down", "Card below"),
    b(["ArrowDown"], "cursor.down", "Card below"),
    b("k", "cursor.up", "Card above"),
    b(["ArrowUp"], "cursor.up", "Card above"),
    b("l", "cursor.right", "Card to the right"),
    b(["ArrowRight"], "cursor.right", "Card to the right"),
    b("gg", "cursor.first", "Newest idea"),
    b("ge", "cursor.last", "Oldest idea"),
    b("gh", "line.start", "Leftmost column"),
    b("gl", "line.end", "Rightmost column"),
    b(["Enter"], "open", "Open idea"),
    b("o", "open", "Open idea"),
    b("f", "search.focus", "Filter by tags and text"),
    b("n", "idea.new", "New idea"),
    b("r", "record", "Record a new idea"),
    b("dd", "idea.delete", "Delete idea"),
    b("u", "history.undo", "Undo the last delete"),
    b("v", "view.toggle", "Switch to list"),
  ],
  browse: [
    b("j", "cursor.down", "Next idea"),
    b(["ArrowDown"], "cursor.down", "Next idea"),
    b("k", "cursor.up", "Previous idea"),
    b(["ArrowUp"], "cursor.up", "Previous idea"),
    b("gg", "cursor.first", "First idea"),
    b("ge", "cursor.last", "Last idea"),
    b(["C-d"], "cursor.halfPageDown", "Half page down"),
    b(["C-u"], "cursor.halfPageUp", "Half page up"),
    b(["Enter"], "open", "Open idea"),
    b("l", "open", "Open idea"),
    b("f", "search.focus", "Filter by tags and text"),
    b("n", "idea.new", "New idea"),
    b("r", "record", "Record a new idea"),
    b("dd", "idea.delete", "Delete idea"),
    b("u", "history.undo", "Undo the last delete"),
    b("v", "view.toggle", "Switch to board"),
  ],
  // Helix normal mode over the idea's text (media count as one character).
  idea: [
    b("h", "move.left", "Left"),
    b(["ArrowLeft"], "move.left", "Left"),
    b("l", "move.right", "Right"),
    b(["ArrowRight"], "move.right", "Right"),
    b("j", "cursor.down", "Down a line"),
    b(["ArrowDown"], "cursor.down", "Down a line"),
    b("k", "cursor.up", "Up a line (from the first line: the tags)"),
    b(["ArrowUp"], "cursor.up", "Up a line"),
    b("w", "word.next", "Next word start"),
    b("e", "word.end", "Next word end"),
    b("b", "word.prev", "Previous word start"),
    b("W", "WORD.next", "Next WORD start"),
    b("E", "WORD.end", "Next WORD end"),
    b("B", "WORD.prev", "Previous WORD start"),
    b("gh", "line.start", "Line start"),
    b("gl", "line.end", "Line end"),
    b("gg", "cursor.first", "Start of the idea"),
    b("ge", "cursor.last", "End of the idea"),
    b(["C-d"], "cursor.halfPageDown", "Half page down"),
    b(["C-u"], "cursor.halfPageUp", "Half page up"),
    b("x", "select.line", "Select line (again: extend)"),
    b(";", "select.collapse", "Collapse selection"),
    b("v", "mode.select", "Select mode"),
    b(["Escape"], "escape", "Select mode: back to normal. Normal mode: back to the list"),
    b("d", "edit.delete", "Delete selection"),
    b("c", "edit.change", "Change selection"),
    b("y", "edit.yank", "Yank (copy) selection"),
    b("p", "edit.pasteAfter", "Paste after"),
    b("P", "edit.pasteBefore", "Paste before"),
    b("u", "history.undo", "Undo"),
    b("U", "history.redo", "Redo"),
    b("i", "insert.start", "Insert before selection"),
    b("a", "insert.end", "Insert after selection"),
    b("o", "insert.below", "New line below"),
    b("O", "insert.above", "New line above"),
    b(["Enter"], "activate", "Play / pause media, open or download a file"),
    b(["Space", "t"], "tags.edit", "Edit tags"),
    b(["Space", "r"], "record", "Record audio here"),
    b(["Space", "D"], "idea.delete", "Delete idea"),
    b("q", "back", "Back to the list"),
  ],
  // Helix normal mode in a single-line field (the filter box, the tags line).
  line: [
    b("h", "move.left", "Left"),
    b(["ArrowLeft"], "move.left", "Left"),
    b("l", "move.right", "Right"),
    b(["ArrowRight"], "move.right", "Right"),
    b("w", "word.next", "Next word start"),
    b("e", "word.end", "Next word end"),
    b("b", "word.prev", "Previous word start"),
    b("W", "WORD.next", "Next WORD start"),
    b("E", "WORD.end", "Next WORD end"),
    b("B", "WORD.prev", "Previous WORD start"),
    b("gh", "line.start", "Line start"),
    b("gl", "line.end", "Line end"),
    b("x", "select.line", "Select everything"),
    b(";", "select.collapse", "Collapse selection"),
    b("v", "mode.select", "Select mode"),
    b("d", "edit.delete", "Delete selection"),
    b("c", "edit.change", "Change selection"),
    b("y", "edit.yank", "Yank selection"),
    b("p", "edit.pasteAfter", "Paste after"),
    b("P", "edit.pasteBefore", "Paste before"),
    b("i", "insert.start", "Insert before selection"),
    b("a", "insert.end", "Insert after selection"),
    b("I", "insert.lineStart", "Insert at the start"),
    b("A", "insert.lineEnd", "Append at the end (after a space, to add a tag)"),
    b("j", "cursor.down", "Down (out of the tags, into the text)"),
    b(["ArrowDown"], "cursor.down", "Down"),
    b("k", "cursor.up", "Up"),
    b(["ArrowUp"], "cursor.up", "Up"),
    b(["Escape"], "escape", "Leave select mode, then leave the field"),
  ],
  settings: [b("h", "back", "Back"), b(["Escape"], "back", "Back")],
  trash: [
    b("j", "cursor.down", "Next idea"),
    b(["ArrowDown"], "cursor.down", "Next idea"),
    b("k", "cursor.up", "Previous idea"),
    b(["ArrowUp"], "cursor.up", "Previous idea"),
    b("gg", "cursor.first", "First idea"),
    b("ge", "cursor.last", "Last idea"),
    b(["Enter"], "trash.restore", "Restore idea"),
    b("u", "trash.restore", "Restore idea"),
    b("D", "trash.empty", "Empty the trash"),
    b("q", "back", "Back"),
    b(["Escape"], "back", "Back"),
  ],
  modal: [],
  // The text viewer for files (a modal; text selection and Ctrl-C work as usual).
  viewer: [
    b("j", "cursor.down", "Scroll down"),
    b(["ArrowDown"], "cursor.down", "Scroll down"),
    b("k", "cursor.up", "Scroll up"),
    b(["ArrowUp"], "cursor.up", "Scroll up"),
    b(["C-d"], "cursor.halfPageDown", "Half page down"),
    b(["C-u"], "cursor.halfPageUp", "Half page up"),
    b("gg", "cursor.first", "Top"),
    b("ge", "cursor.last", "Bottom"),
    b("y", "edit.yank", "Copy everything"),
    b("q", "back", "Close"),
    b(["Escape"], "back", "Close"),
  ],
  confirm: [
    b("y", "confirm", "Confirm"),
    b(["Enter"], "confirm", "Confirm"),
    b("n", "cancel", "Cancel"),
    b(["Escape"], "cancel", "Cancel"),
  ],
};
