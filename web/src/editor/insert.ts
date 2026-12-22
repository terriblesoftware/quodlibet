// Placing top-level nodes (media, upload placeholders) at a document position.
import type { Node } from "prosemirror-model";
import { TextSelection, type Transaction } from "prosemirror-state";
import { N } from "./schema";

/**
 * Inserts `nodes` at the top-level boundary nearest to `pos`:
 * - between top-level blocks: right there;
 * - in a paragraph or heading: before it, after it, or splitting it at `pos`;
 * - inside a list, quote or code block: after that whole block.
 * Leaves the cursor at the start of the text line right after the inserted nodes.
 */
export function insertTopLevel(tr: Transaction, pos: number, nodes: readonly Node[]): Transaction {
  const $pos = tr.doc.resolve(pos);
  let at: number;
  if ($pos.depth === 0) {
    at = pos;
  } else {
    const top = $pos.node(1);
    if (top.isTextblock && $pos.depth === 1) {
      if ($pos.parentOffset === 0) at = $pos.before(1);
      else if ($pos.parentOffset === top.content.size) at = $pos.after(1);
      else {
        tr.split(pos);
        // After the split, the boundary sits right after the first half's closing token.
        at = pos + 1;
      }
    } else {
      at = $pos.after(1);
    }
  }
  tr.insert(at, nodes);
  const end = at + nodes.reduce((size, n) => size + n.nodeSize, 0);
  // The cursor always lands in a text line right below the inserted nodes (created if there
  // is none), never on the nodes themselves: typing on must not replace what was inserted.
  if (!tr.doc.resolve(end).nodeAfter?.isTextblock) tr.insert(end, N.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, end + 1));
}
