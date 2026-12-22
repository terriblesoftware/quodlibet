// Conversion between the editor document and the idea's blocks.
//
// Runs of text nodes become one markdown text block each; every media node is one block.
// Pending uploads are not saved (they become media nodes when done). Text blocks have no
// identity in the editor, so the n-th text run reuses the id of the n-th text block of the
// last saved version — enough to keep ids stable while you type.
import type { Node } from "prosemirror-model";
import type { Block, BlockContent, BlockId, ContentBlock } from "../api/types";
import { markdownParser, toMarkdown } from "./markdown";
import { N, nextLocalKey } from "./schema";

export function blocksToDoc(blocks: readonly Block[]): Node {
  const children: Node[] = [];
  for (const block of blocks) {
    if (block.content.kind === "text") {
      const parsed = markdownParser.parse(block.content.markdown);
      parsed?.forEach((n) => {
        children.push(n);
      });
    } else {
      children.push(
        N.media.create({
          blockId: block.id,
          content: block.content,
          localKey: nextLocalKey(),
        }),
      );
    }
  }
  // Always end with a paragraph so there is somewhere to type after trailing media.
  if (children.length === 0 || children.at(-1)?.type !== N.paragraph) {
    children.push(N.paragraph.create());
  }
  return N.doc.create(null, children);
}

export type Conversion = {
  blocks: ContentBlock[];
  /** For each media node saved without an id: its local key and index in `blocks`. */
  unsaved: { localKey: string; index: number }[];
};

/** The ids of an idea's blocks, as of its last saved version. */
export type SavedIds = { text: readonly BlockId[]; media: ReadonlySet<BlockId> };

export function savedIds(blocks: readonly Block[]): SavedIds {
  return {
    text: blocks.filter((b) => b.content.kind === "text").map((b) => b.id),
    media: new Set(blocks.filter((b) => b.content.kind !== "text").map((b) => b.id)),
  };
}

export function docToBlocks(doc: Node, saved: SavedIds): Conversion {
  const blocks: ContentBlock[] = [];
  const unsaved: Conversion["unsaved"] = [];
  const usedIds = new Set<BlockId>();
  let run: Node[] = [];
  let textIndex = 0;

  const flush = () => {
    if (run.length === 0) return;
    const markdown = toMarkdown(N.doc.create(null, run));
    run = [];
    if (!markdown) return;
    const id = saved.text[textIndex++];
    blocks.push(
      id === undefined
        ? { content: { kind: "text", markdown } }
        : { id, content: { kind: "text", markdown } },
    );
    if (id !== undefined) usedIds.add(id);
  };

  doc.forEach((node) => {
    if (node.type === N.media) {
      flush();
      const content = node.attrs["content"] as BlockContent;
      const id = node.attrs["blockId"] as BlockId | null;
      // Media brought back by undo, or pasted from another idea, can carry the id of a block
      // that isn't (or no longer) part of this idea: it is saved as a new block.
      if (id !== null && saved.media.has(id) && !usedIds.has(id)) {
        usedIds.add(id);
        blocks.push({ id, content });
      } else {
        unsaved.push({ localKey: node.attrs["localKey"] as string, index: blocks.length });
        blocks.push({ content });
      }
    } else if (node.type === N.pending) {
      flush();
    } else {
      run.push(node);
    }
  });
  flush();
  return { blocks, unsaved };
}

/** Whether a document has no content worth keeping. */
export function isEmptyDoc(doc: Node): boolean {
  let empty = true;
  doc.forEach((n) => {
    if (n.type !== N.paragraph || n.textContent.trim() !== "") empty = false;
  });
  return empty;
}
