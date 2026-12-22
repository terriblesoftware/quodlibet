// Helix normal mode on top of ProseMirror.
//
// The plugin keeps a Helix selection (anchor and head as document positions of characters,
// see model.ts), maps it through every change, and draws it as decorations: a block cursor on
// the head and a shaded range. The document itself stays non-editable in normal mode; the
// commands below change it through ordinary transactions (so undo works as usual).
import { redo, undo } from "prosemirror-history";
import type { Slice } from "prosemirror-model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import {
  type Char,
  charAt,
  chars,
  lineEnd,
  lineStart,
  moveChar,
  nextWordEnd,
  nextWordStart,
  prevWordStart,
  type Sel,
  selectLine,
  selRange,
} from "./model";

type HxState = {
  active: boolean;
  /** Document positions of the anchor and head characters. */
  anchor: number;
  head: number;
  /** The column (x) kept across consecutive vertical moves. */
  goalX: number | null;
};

const key = new PluginKey<HxState>("helix");

export const helixPlugin = new Plugin<HxState>({
  key,
  state: {
    init: () => ({ active: false, anchor: 0, head: 0, goalX: null }),
    apply(tr, value) {
      const meta = tr.getMeta(key) as Partial<HxState> | undefined;
      let next = value;
      if (tr.docChanged) {
        next = {
          ...next,
          anchor: tr.mapping.map(next.anchor, -1),
          head: tr.mapping.map(next.head, -1),
        };
      }
      return meta ? { ...next, ...meta } : next;
    },
  },
  props: {
    decorations(state) {
      const hx = key.getState(state);
      if (!hx?.active) return null;
      const cs = chars(state.doc);
      if (cs.length === 0) return null;
      const a = charAt(cs, hx.anchor);
      const h = charAt(cs, hx.head);
      const decos: Decoration[] = [];
      // Adjacent selected characters share one decoration, so long selections stay cheap.
      const runs: { from: number; to: number }[] = [];
      for (let i = Math.min(a, h); i <= Math.max(a, h); i++) {
        const c = cs[i] as Char;
        const cls = i === h ? "hx-cursor" : "hx-sel";
        if (c.kind === "atom")
          decos.push(Decoration.node(c.pos, c.pos + c.size, { class: `${cls}-node` }));
        else if (c.kind === "eol")
          decos.push(
            Decoration.widget(c.pos, () => eolMark(cls), { side: 1, key: `${cls}-${c.pos}` }),
          );
        else if (i === h) decos.push(Decoration.inline(c.pos, c.pos + c.size, { class: cls }));
        else {
          const last = runs.at(-1);
          if (last?.to === c.pos) last.to += c.size;
          else runs.push({ from: c.pos, to: c.pos + c.size });
        }
      }
      for (const r of runs) decos.push(Decoration.inline(r.from, r.to, { class: "hx-sel" }));
      return DecorationSet.create(state.doc, decos);
    },
  },
});

function eolMark(cls: string): HTMLElement {
  const span = document.createElement("span");
  span.className = `${cls} hx-eol`;
  span.textContent = " ";
  return span;
}

// ── Reading and writing the selection ───────────────────────────────────────────────────

/** The selection as character indices into `cs`. */
function current(state: EditorState, cs: readonly Char[]): Sel {
  const hx = key.getState(state);
  return { anchor: charAt(cs, hx?.anchor ?? 0), head: charAt(cs, hx?.head ?? 0) };
}

function setSel(
  tr: Transaction,
  cs: readonly Char[],
  sel: Sel,
  goalX: number | null = null,
): Transaction {
  const a = cs[sel.anchor];
  const h = cs[sel.head];
  if (!a || !h) return tr;
  return tr.setMeta(key, { anchor: a.pos, head: h.pos, goalX });
}

export function activate(view: EditorView, active: boolean) {
  view.dispatch(view.state.tr.setMeta(key, { active }));
}

/** Puts the normal-mode cursor on the character at document position `pos`. */
export function placeCursor(view: EditorView, pos: number) {
  const cs = chars(view.state.doc);
  const i = charAt(cs, pos);
  view.dispatch(setSel(view.state.tr, cs, { anchor: i, head: i }));
}

/**
 * Leaving insert mode: the cursor lands on the character before the text cursor (like
 * Helix), unless the text cursor is at the start of a line.
 */
export function cursorFromInsert(view: EditorView) {
  const { $head } = view.state.selection;
  const pos = $head.parentOffset > 0 ? $head.pos - 1 : $head.pos;
  placeCursor(view, pos);
}

/** Whether the cursor (head) is on the first line of the document. */
export function onFirstLine(state: EditorState): boolean {
  const cs = chars(state.doc);
  return (cs[current(state, cs).head]?.line ?? 0) === 0;
}

/** The document range of the selection, and the media/file under the cursor, if any. */
export function selectionInfo(state: EditorState): {
  from: number;
  to: number;
  headAtom: number | null;
} {
  const cs = chars(state.doc);
  const sel = current(state, cs);
  const { from, to } = selRange(cs, sel, state.doc.content.size);
  const head = cs[sel.head];
  return { from, to, headAtom: head?.kind === "atom" ? head.pos : null };
}

// ── Commands ────────────────────────────────────────────────────────────────────────────

export type HelixCommand =
  | "left"
  | "right"
  | "down"
  | "up"
  | "halfDown"
  | "halfUp"
  | "wordNext"
  | "wordEnd"
  | "wordPrev"
  | "WORDNext"
  | "WORDEnd"
  | "WORDPrev"
  | "lineStart"
  | "lineEnd"
  | "docStart"
  | "docEnd"
  | "selectLine"
  | "collapse"
  | "delete"
  | "change"
  | "yank"
  | "pasteAfter"
  | "pasteBefore"
  | "undo"
  | "redo";

/** One yank register, like Helix's default register. Text also goes to the clipboard. */
let register: Slice | null = null;

/**
 * Runs a normal-mode command. `extend` is select mode (`v`): motions move only the head.
 * Returns the document position to start inserting at, for `change`.
 */
export function runHelix(
  view: EditorView,
  cmd: HelixCommand,
  count: number,
  extend: boolean,
): number | null {
  const { state } = view;
  const cs = chars(state.doc);
  if (cs.length === 0) return null;
  const sel = current(state, cs);
  const n = Math.max(1, count);
  const to = (head: number, goalX: number | null = null) =>
    view.dispatch(setSel(state.tr, cs, { anchor: extend ? sel.anchor : head, head }, goalX));
  const word = (motion: typeof nextWordStart, long: boolean) => {
    let s = sel;
    for (let i = 0; i < n; i++) s = motion(cs, s.head, long);
    view.dispatch(setSel(state.tr, cs, extend ? { anchor: sel.anchor, head: s.head } : s));
  };

  switch (cmd) {
    case "left":
      to(moveChar(cs, sel.head, -n));
      return null;
    case "right":
      to(moveChar(cs, sel.head, n));
      return null;
    case "down":
    case "up":
    case "halfDown":
    case "halfUp": {
      const lines =
        cmd === "halfDown" || cmd === "halfUp"
          ? n * Math.max(1, Math.floor(innerHeight / 2 / 28))
          : n;
      const dir = cmd === "down" || cmd === "halfDown" ? 1 : -1;
      const goal = key.getState(state)?.goalX ?? rectOf(view, cs[sel.head] as Char).left;
      let h = sel.head;
      for (let i = 0; i < lines; i++) {
        const next = verticalStep(view, cs, h, dir, goal);
        if (next === null) break;
        h = next;
      }
      to(h, goal);
      return null;
    }
    case "wordNext":
      word(nextWordStart, false);
      return null;
    case "wordEnd":
      word(nextWordEnd, false);
      return null;
    case "wordPrev":
      word(prevWordStart, false);
      return null;
    case "WORDNext":
      word(nextWordStart, true);
      return null;
    case "WORDEnd":
      word(nextWordEnd, true);
      return null;
    case "WORDPrev":
      word(prevWordStart, true);
      return null;
    case "lineStart":
      to(lineStart(cs, sel.head));
      return null;
    case "lineEnd":
      to(lineEnd(cs, sel.head));
      return null;
    case "docStart":
      to(0);
      return null;
    case "docEnd":
      to(cs.length - 1);
      return null;
    case "selectLine":
      view.dispatch(setSel(state.tr, cs, selectLine(cs, sel, n)));
      return null;
    case "collapse":
      view.dispatch(setSel(state.tr, cs, { anchor: sel.head, head: sel.head }));
      return null;
    case "yank": {
      yank(state, cs, sel);
      return null;
    }
    case "delete":
    case "change": {
      const { from, to: end } = yank(state, cs, sel);
      const tr = state.tr.delete(from, end);
      const after = chars(tr.doc);
      const i = charAt(after, tr.mapping.map(from));
      view.dispatch(setSel(tr, after, { anchor: i, head: i }).scrollIntoView());
      return cmd === "change" ? tr.mapping.map(from) : null;
    }
    case "pasteAfter":
    case "pasteBefore": {
      if (!register) return null;
      const { from, to: end } = selRange(cs, sel, state.doc.content.size);
      const at = cmd === "pasteAfter" ? end : from;
      const tr = state.tr.replace(at, at, register);
      const after = chars(tr.doc);
      const start = charAt(after, at);
      const stop = charAt(after, Math.max(at, tr.mapping.map(at, 1) - 1));
      view.dispatch(
        setSel(tr, after, { anchor: start, head: Math.max(start, stop) }).scrollIntoView(),
      );
      return null;
    }
    case "undo":
    case "redo":
      (cmd === "undo" ? undo : redo)(state, view.dispatch);
      return null;
  }
}

function yank(state: EditorState, cs: readonly Char[], sel: Sel): { from: number; to: number } {
  const range = selRange(cs, sel, state.doc.content.size);
  register = state.doc.slice(range.from, range.to);
  const text = state.doc.textBetween(range.from, range.to, "\n", "\n");
  navigator.clipboard?.writeText(text).catch(() => {
    // Clipboard access may be denied; the internal register still has it.
  });
  return range;
}

// ── Visual lines ────────────────────────────────────────────────────────────────────────

type Rect = { left: number; top: number; bottom: number };

function rectOf(view: EditorView, c: Char): Rect {
  if (c.kind === "atom") {
    const el = view.nodeDOM(c.pos);
    if (el instanceof HTMLElement) {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, bottom: r.bottom };
    }
  }
  const r = view.coordsAtPos(c.pos, 1);
  return { left: r.left, top: r.top, bottom: r.bottom };
}

/**
 * The character on the next (dir 1) or previous (dir -1) visual line closest to column
 * `goalX`, or null at the edge of the document. Only the current and target lines are
 * measured, so this stays cheap however long the document is.
 */
function verticalStep(
  view: EditorView,
  cs: readonly Char[],
  from: number,
  dir: 1 | -1,
  goalX: number,
): number | null {
  const cur = rectOf(view, cs[from] as Char);
  let targetTop: number | null = null;
  let best: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = from + dir; i >= 0 && i < cs.length; i += dir) {
    const r = rectOf(view, cs[i] as Char);
    const sameLine = dir > 0 ? r.top < cur.bottom - 2 : r.bottom > cur.top + 2;
    if (targetTop === null) {
      if (sameLine) continue;
      targetTop = r.top;
    } else if (Math.abs(r.top - targetTop) > 2) {
      break; // past the target line
    }
    const dist = Math.abs(r.left - goalX);
    if (dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  }
  return best;
}

/** Where insert mode starts relative to the selection: before it (i) or after it (a). */
export function insertPos(state: EditorState, at: "start" | "end"): TextSelection | null {
  const cs = chars(state.doc);
  if (cs.length === 0) return null;
  const sel = current(state, cs);
  const lo = cs[Math.min(sel.anchor, sel.head)] as Char;
  const hi = cs[Math.max(sel.anchor, sel.head)] as Char;
  const pos = at === "start" ? lo.pos : hi.pos + hi.size;
  const $pos = state.doc.resolve(Math.min(pos, state.doc.content.size));
  // On media there is no text position: use the nearest text on the chosen side.
  const found =
    TextSelection.findFrom($pos, at === "start" ? -1 : 1, true) ??
    TextSelection.findFrom($pos, at === "start" ? 1 : -1, true);
  return found instanceof TextSelection ? found : null;
}
