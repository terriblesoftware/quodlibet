// Editing behaviour: markdown-style shortcuts as you type, standard key bindings, history.
import {
  baseKeymap,
  chainCommands,
  exitCode,
  setBlockType,
  toggleMark,
  wrapIn,
} from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { history, redo, undo } from "prosemirror-history";
import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  undoInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { keymap } from "prosemirror-keymap";
import type { MarkType } from "prosemirror-model";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { type Command, Plugin, Selection } from "prosemirror-state";
import { M, N, nextLocalKey } from "./schema";

/** `**bold**`, `*em*`, `` `code` ``: wraps the delimited text in a mark as you type. */
function markRule(pattern: RegExp, type: MarkType): InputRule {
  return new InputRule(pattern, (state, match, start, end) => {
    const [whole, inner] = match;
    if (!whole || !inner) return null;
    const textStart = start + whole.indexOf(inner);
    const textEnd = textStart + inner.length;
    const tr = state.tr;
    if (textEnd < end) tr.delete(textEnd, end);
    if (textStart > start) tr.delete(start, textStart);
    tr.addMark(start, start + inner.length, type.create());
    return tr.removeStoredMark(type);
  });
}

function rules(): Plugin {
  return inputRules({
    rules: [
      textblockTypeInputRule(/^(#{1,3})\s$/, N.heading, (match) => ({
        level: match[1]?.length ?? 1,
      })),
      wrappingInputRule(/^\s*>\s$/, N.blockquote),
      // Typing a list marker at the start of an item that is already in a list is habit, not
      // a request for a nested list: just drop the marker.
      new InputRule(/^\s*(?:[-*]|\d+\.)\s$/, (state, _match, start, end) => {
        const $start = state.doc.resolve(start);
        const inItem =
          $start.depth >= 2 && $start.node(-1).type === N.list_item && $start.index(-1) === 0;
        return inItem ? state.tr.delete(start, end) : null;
      }),
      wrappingInputRule(/^\s*([-*])\s$/, N.bullet_list),
      wrappingInputRule(
        /^(\d{1,9})\.\s$/,
        N.ordered_list,
        (match) => ({ order: Number(match[1]) }),
        (match, node) => node.childCount + node.attrs["order"] === Number(match[1]),
      ),
      textblockTypeInputRule(/^```$/, N.code_block),
      markRule(/\*\*([^*]+)\*\*$/, M.strong),
      markRule(/(?<![*\w])\*([^*\s][^*]*)\*$/, M.em),
      markRule(/`([^`]+)`$/, M.code),
    ],
  });
}

/**
 * In an empty top-level paragraph, Backspace and Delete remove the paragraph itself (unless it
 * is the only thing in the document). ProseMirror's defaults can't: with nothing before it
 * there is nothing to join, and a neighbouring atom (an image) would be deleted instead.
 */
export const deleteEmptyParagraph: (dir: -1 | 1) => Command = (dir) => (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (
    !empty ||
    $from.depth !== 1 ||
    $from.parent.type !== N.paragraph ||
    $from.parent.content.size > 0
  ) {
    return false;
  }
  if (state.doc.childCount < 2) return false;
  if (dispatch) {
    const start = $from.before(1);
    const tr = state.tr.delete(start, $from.after(1));
    // Land at the end of what came before (Backspace) or the start of what follows (Delete),
    // falling back to the other side at the document's edges.
    const target = dir < 0 && start > 0 ? start - 1 : Math.min(start, tr.doc.content.size);
    tr.setSelection(Selection.near(tr.doc.resolve(target), dir < 0 && start > 0 ? -1 : 1));
    dispatch(tr.scrollIntoView());
  }
  return true;
};

const hardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView());
  return true;
});

const indentCode: Command = (state, dispatch) => {
  if (!state.selection.$from.parent.type.spec.code) return false;
  dispatch?.(state.tr.insertText("\t").scrollIntoView());
  return true;
};

/**
 * Tab never leaves the text while writing: the focus would move to some button, and what is
 * typed next would be lost (or press it). `Esc` first, then Tab.
 */
const stay: Command = () => true;

/**
 * Invariant: the document always ends with a paragraph, so there is always a line to type on
 * after a trailing image, list or heading. The appended paragraph is empty, which is never
 * saved, and stays out of the undo history.
 */
export const trailingParagraph = new Plugin({
  appendTransaction(_transactions, _old, state) {
    if (state.doc.lastChild?.type === N.paragraph) return null;
    return state.tr
      .insert(state.doc.content.size, N.paragraph.create())
      .setMeta("addToHistory", false);
  },
});

/**
 * Invariant: every media node has its own `localKey` (and block id). A copy made by yanking and
 * pasting, or by dragging with Ctrl, would otherwise be mistaken for the original on saving.
 */
export const distinctMedia = new Plugin({
  appendTransaction(transactions, _old, state) {
    if (!transactions.some((t) => t.docChanged)) return null;
    const seen = new Set<unknown>();
    const tr = state.tr;
    state.doc.forEach((node, pos) => {
      if (node.type !== N.media) return;
      if (seen.has(node.attrs["localKey"])) {
        tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          blockId: null,
          localKey: nextLocalKey(),
        });
      }
      seen.add(node.attrs["localKey"]);
    });
    return tr.docChanged ? tr.setMeta("addToHistory", false) : null;
  },
});

export function editorPlugins(opts: { onEscape: () => void }): Plugin[] {
  return [
    rules(),
    keymap({
      "Mod-z": undo,
      "Shift-Mod-z": redo,
      "Mod-y": redo,
      Backspace: chainCommands(undoInputRule, deleteEmptyParagraph(-1)),
      Delete: deleteEmptyParagraph(1),
      "Mod-b": toggleMark(M.strong),
      "Mod-i": toggleMark(M.em),
      "Mod-`": toggleMark(M.code),
      "Shift-Enter": hardBreak,
      Enter: splitListItem(N.list_item),
      Tab: chainCommands(sinkListItem(N.list_item), indentCode, stay),
      "Shift-Tab": chainCommands(liftListItem(N.list_item), stay),
      "Mod-Alt-0": setBlockType(N.paragraph),
      "Mod->": wrapIn(N.blockquote),
      Escape: () => {
        opts.onEscape();
        return true;
      },
    }),
    keymap(baseKeymap),
    history(),
    trailingParagraph,
    distinctMedia,
    dropCursor({ width: 2 }),
    gapCursor(),
  ];
}
