// Helix normal mode over a single line of plain text (the filter box, the tags line).
//
// Reuses the editor's character model and motions: the text becomes characters plus one
// end-of-line, so the cursor can sit after the last character, as in Helix. Every command is
// a pure function of (text, selection) → (text, selection, maybe "start inserting here").
import {
  type Char,
  lineEnd,
  lineStart,
  moveChar,
  nextWordEnd,
  nextWordStart,
  prevWordStart,
  type Sel,
  selRange,
} from "../../editor/helix/model";

export type LineCommand =
  | "left"
  | "right"
  | "wordNext"
  | "wordEnd"
  | "wordPrev"
  | "WORDNext"
  | "WORDEnd"
  | "WORDPrev"
  | "lineStart"
  | "lineEnd"
  | "selectAll"
  | "collapse"
  | "delete"
  | "change"
  | "yank"
  | "pasteAfter"
  | "pasteBefore"
  | "insertBefore"
  | "insertAfter"
  | "insertLineStart"
  | "insertLineEnd";

export type LineState = { text: string; sel: Sel };

export type LineResult = LineState & {
  /** Set when the command enters insert mode: the caret offset in the text. */
  insertAt?: number;
  /** Set when the command yanked or deleted text (the new register content). */
  yanked?: string;
};

export function lineChars(text: string): Char[] {
  const out: Char[] = [];
  let pos = 0;
  for (const c of text) {
    out.push({ pos, size: c.length, kind: "text", c, line: 0 });
    pos += c.length;
  }
  out.push({ pos, size: 0, kind: "eol", c: "\n", line: 0 });
  return out;
}

/** Keeps a selection inside the text after it changed. */
export function clampSel(text: string, sel: Sel): Sel {
  const last = lineChars(text).length - 1;
  return { anchor: Math.min(sel.anchor, last), head: Math.min(sel.head, last) };
}

/** The selection that a text caret at `offset` turns into when leaving insert mode. */
export function selFromCaret(text: string, offset: number): Sel {
  const cs = lineChars(text);
  // The cursor lands on the character before the caret (like Helix), if there is one.
  const i = cs.findIndex((c) => c.pos >= offset);
  const at = Math.max(0, (i < 0 ? cs.length - 1 : i) - (offset > 0 ? 1 : 0));
  return { anchor: at, head: at };
}

export type LineOptions = {
  /**
   * `A` on text that doesn't end in whitespace adds a space first, so the next word (a tag)
   * can be typed straight away.
   */
  spaceBeforeAppend?: boolean;
};

export function runLine(
  state: LineState,
  cmd: LineCommand,
  count: number,
  extend: boolean,
  register: string,
  options: LineOptions = {},
): LineResult {
  const { text, sel } = state;
  const cs = lineChars(text);
  const n = Math.max(1, count);
  const to = (head: number): LineResult => ({
    text,
    sel: { anchor: extend ? sel.anchor : head, head },
  });
  const word = (motion: typeof nextWordStart, long: boolean): LineResult => {
    let s = sel;
    for (let i = 0; i < n; i++) s = motion(cs, s.head, long);
    return { text, sel: extend ? { anchor: sel.anchor, head: s.head } : s };
  };
  const range = () => selRange(cs, sel, text.length);

  switch (cmd) {
    case "left":
      return to(moveChar(cs, sel.head, -n));
    case "right":
      return to(moveChar(cs, sel.head, n));
    case "wordNext":
      return word(nextWordStart, false);
    case "wordEnd":
      return word(nextWordEnd, false);
    case "wordPrev":
      return word(prevWordStart, false);
    case "WORDNext":
      return word(nextWordStart, true);
    case "WORDEnd":
      return word(nextWordEnd, true);
    case "WORDPrev":
      return word(prevWordStart, true);
    case "lineStart":
      return to(lineStart(cs, sel.head));
    case "lineEnd":
      return to(lineEnd(cs, sel.head));
    case "selectAll":
      return { text, sel: { anchor: 0, head: cs.length - 1 } };
    case "collapse":
      return { text, sel: { anchor: sel.head, head: sel.head } };
    case "yank": {
      const { from, to: end } = range();
      return { text, sel, yanked: text.slice(from, end) };
    }
    case "delete":
    case "change": {
      const { from, to: end } = range();
      const next = text.slice(0, from) + text.slice(end);
      const at = lineChars(next).findIndex((c) => c.pos >= from);
      const head = Math.max(0, at);
      return {
        text: next,
        sel: { anchor: head, head },
        yanked: text.slice(from, end),
        ...(cmd === "change" ? { insertAt: from } : {}),
      };
    }
    case "pasteAfter":
    case "pasteBefore": {
      if (!register) return { text, sel };
      const { from, to: end } = range();
      const at = cmd === "pasteAfter" ? end : from;
      const next = text.slice(0, at) + register + text.slice(at);
      const ncs = lineChars(next);
      const start = ncs.findIndex((c) => c.pos >= at);
      const stop = ncs.findIndex((c) => c.pos >= at + register.length) - 1;
      return { text: next, sel: { anchor: start, head: Math.max(start, stop) } };
    }
    case "insertBefore":
      return { text, sel, insertAt: range().from };
    case "insertAfter":
      return { text, sel, insertAt: range().to };
    case "insertLineStart":
      return { text, sel, insertAt: 0 };
    case "insertLineEnd": {
      if (options.spaceBeforeAppend && text !== "" && !/\s$/u.test(text)) {
        return { text: `${text} `, sel, insertAt: text.length + 1 };
      }
      return { text, sel, insertAt: text.length };
    }
  }
}
