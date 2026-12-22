// Helix-style selections over a ProseMirror document.
//
// The document is flattened into a sequence of "characters": every code point of text, an
// end-of-line after every textblock, and one character for each media (or upload) block.
// A selection is a pair of character indices (anchor, head), both inclusive, exactly like
// Helix: a cursor is a one-character selection. Motions are pure functions on this model.
import type { Node } from "prosemirror-model";
import { N } from "../schema";

export type CharKind = "text" | "eol" | "atom";

export type Char = {
  /** Document position of the character (for "eol": the end of the textblock's content). */
  pos: number;
  /** How many document positions it covers (0 for "eol"). */
  size: number;
  kind: CharKind;
  /** The character itself; "\n" for eol and hard breaks, U+FFFC for media. */
  c: string;
  /** Index of the line (textblock or media block) the character belongs to. */
  line: number;
};

export type Sel = { anchor: number; head: number };

export function chars(doc: Node): Char[] {
  const out: Char[] = [];
  let line = 0;
  doc.descendants((node, pos) => {
    if (node.type === N.media || node.type === N.pending) {
      out.push({ pos, size: node.nodeSize, kind: "atom", c: "￼", line: line++ });
      return false;
    }
    if (!node.isTextblock) return true;
    const start = pos + 1;
    node.forEach((child, offset) => {
      if (child.isText) {
        let p = start + offset;
        for (const c of child.text ?? "") {
          out.push({ pos: p, size: c.length, kind: "text", c, line });
          p += c.length;
        }
      } else {
        // Hard breaks and other inline leaves read as whitespace.
        out.push({ pos: start + offset, size: child.nodeSize, kind: "text", c: "\n", line });
      }
    });
    out.push({ pos: start + node.content.size, size: 0, kind: "eol", c: "\n", line: line++ });
    return false;
  });
  return out;
}

/** The character at or just before document position `pos`. */
export function charAt(cs: readonly Char[], pos: number): number {
  let lo = 0;
  let hi = cs.length - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cs[mid] as Char;
    if (c.pos <= pos) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

type Class = "space" | "word" | "punct";

function classOf(c: Char | undefined, long: boolean): Class {
  if (!c || c.kind === "eol" || /\s/u.test(c.c)) return "space";
  if (long || c.kind === "atom") return long ? "word" : "punct";
  return /[\p{L}\p{N}_]/u.test(c.c) ? "word" : "punct";
}

const clamp = (i: number, n: number) => Math.max(0, Math.min(i, n - 1));

/** `w` / `W`: select to just before the start of the next word. */
export function nextWordStart(cs: readonly Char[], head: number, long: boolean): Sel {
  const n = cs.length;
  const cls = (i: number) => classOf(cs[i], long);
  let i = head;
  // Starting on the last character of a word, the next word is the one selected.
  if (i + 1 < n && cls(i) !== cls(i + 1)) i++;
  const anchor = i;
  const c = cls(i);
  if (c !== "space") while (i + 1 < n && cls(i + 1) === c) i++;
  while (i + 1 < n && cls(i + 1) === "space") i++;
  return { anchor, head: i };
}

/** `e` / `E`: select to the end of the next word. */
export function nextWordEnd(cs: readonly Char[], head: number, long: boolean): Sel {
  const n = cs.length;
  const cls = (i: number) => classOf(cs[i], long);
  let i = head;
  if (i + 1 < n && cls(i) !== cls(i + 1)) i++;
  const anchor = i;
  while (i + 1 < n && cls(i) === "space") i++;
  const c = cls(i);
  while (i + 1 < n && cls(i + 1) === c) i++;
  return { anchor, head: i };
}

/** `b` / `B`: select back to the start of the previous word. */
export function prevWordStart(cs: readonly Char[], head: number, long: boolean): Sel {
  const cls = (i: number) => classOf(cs[i], long);
  let i = head;
  if (i - 1 >= 0 && cls(i) !== cls(i - 1)) i--;
  const anchor = i;
  while (i - 1 >= 0 && cls(i) === "space") i--;
  const c = cls(i);
  while (i - 1 >= 0 && cls(i - 1) === c) i--;
  return { anchor, head: i };
}

/** First and last character index of line `line`. */
export function lineBounds(cs: readonly Char[], line: number): [number, number] {
  let first = -1;
  let last = -1;
  for (let i = 0; i < cs.length; i++) {
    if ((cs[i] as Char).line === line) {
      if (first < 0) first = i;
      last = i;
    } else if (first >= 0) break;
  }
  return [Math.max(0, first), Math.max(0, last)];
}

/** `gh`: start of the line. */
export function lineStart(cs: readonly Char[], head: number): number {
  return lineBounds(cs, (cs[head] as Char).line)[0];
}

/** `gl`: last character of the line before its end (or the end, on an empty line). */
export function lineEnd(cs: readonly Char[], head: number): number {
  const [first, last] = lineBounds(cs, (cs[head] as Char).line);
  return (cs[last] as Char).kind === "eol" && last > first ? last - 1 : last;
}

/**
 * `x`: select the whole line (including its end). If the selection already covers whole
 * lines, extend it by the next line.
 */
export function selectLine(cs: readonly Char[], sel: Sel, count: number): Sel {
  const from = Math.min(sel.anchor, sel.head);
  const to = Math.max(sel.anchor, sel.head);
  const [first] = lineBounds(cs, (cs[from] as Char).line);
  let [, last] = lineBounds(cs, (cs[to] as Char).line);
  const alreadyWhole = from === first && to === last;
  let extra = alreadyWhole ? count : count - 1;
  while (extra-- > 0 && last + 1 < cs.length)
    [, last] = lineBounds(cs, (cs[last + 1] as Char).line);
  return { anchor: first, head: last };
}

export function moveChar(cs: readonly Char[], head: number, delta: number): number {
  return clamp(head + delta, cs.length);
}

/** The document range a selection covers, for deleting or copying it. */
export function selRange(
  cs: readonly Char[],
  sel: Sel,
  docEnd: number,
): { from: number; to: number } {
  const lo = Math.min(sel.anchor, sel.head);
  const hi = Math.max(sel.anchor, sel.head);
  const from = (cs[lo] as Char).pos;
  // Up to the next character, so that a selected line end joins the lines around it.
  const next = cs[hi + 1];
  const last = cs[hi] as Char;
  const to = next ? next.pos : Math.min(docEnd, last.pos + last.size);
  return { from, to: Math.max(from, to) };
}
