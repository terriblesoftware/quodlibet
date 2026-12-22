// Addressing the document's top-level blocks by index.
import type { Node } from "prosemirror-model";
import { Selection, TextSelection, type Transaction } from "prosemirror-state";
import type { InsertAt } from "../machines/idea";
import { N } from "./schema";

/** Document position where top-level block `index` starts. */
export function blockPos(doc: Node, index: number): number {
  let pos = 0;
  for (let i = 0; i < index && i < doc.childCount; i++) pos += doc.child(i).nodeSize;
  return pos;
}

/** Index of the top-level block containing `pos`. */
export function blockIndexAt(doc: Node, pos: number): number {
  const $pos = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  return Math.min($pos.index(0), doc.childCount - 1);
}

/**
 * A transaction that places the cursor for insert mode relative to block `index`: at its
 * start or end, or in a new empty line below or above it.
 */
export function insertSelection(tr: Transaction, index: number, at: InsertAt): Transaction {
  const doc = tr.doc;
  const i = Math.max(0, Math.min(index, doc.childCount - 1));
  const start = blockPos(doc, i);
  const node = doc.child(i);
  const end = start + node.nodeSize;
  switch (at) {
    case "below":
    case "above": {
      const at_ = at === "below" ? end : start;
      tr.insert(at_, N.paragraph.create());
      return tr.setSelection(TextSelection.create(tr.doc, at_ + 1));
    }
    case "start":
    case "end": {
      // Text positions only; from a media block this lands in the nearest text.
      const dir = at === "start" ? 1 : -1;
      const from = tr.doc.resolve(at === "start" ? start : end);
      const sel =
        Selection.findFrom(from, dir, true) ??
        Selection.findFrom(from, -dir, true) ??
        Selection.near(from, dir);
      return tr.setSelection(sel);
    }
  }
}
