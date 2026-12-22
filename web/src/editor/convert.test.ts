import { describe, expect, it } from "vitest";
import type { BlobHash, Block, BlockId } from "../api/types";
import { blocksToDoc, docToBlocks, isEmptyDoc, savedIds } from "./convert";
import { N, schema } from "./schema";

const id = (n: number) => `0000000000000000000000000${n}` as BlockId;
const hash = "a".repeat(64) as BlobHash;
const at = "2026-01-01T00:00:00Z";
const text = (n: number, markdown: string): Block => ({
  id: id(n),
  content: { kind: "text", markdown },
  created_at: at,
  updated_at: at,
});
const image = (n: number): Block => ({
  id: id(n),
  content: { kind: "image", blob: hash, width: 2, height: 3 },
  created_at: at,
  updated_at: at,
});

describe("doc <-> blocks", () => {
  it("round-trips text and media blocks", () => {
    const blocks = [
      text(1, "# Riff\n\nA *riff* in **D**"),
      image(2),
      text(3, "- slower\n- faster"),
    ];
    const doc = blocksToDoc(blocks);
    const { blocks: out, unsaved } = docToBlocks(doc, savedIds(blocks));
    expect(unsaved).toEqual([]);
    expect(out).toEqual([
      { id: id(1), content: { kind: "text", markdown: "# Riff\n\nA *riff* in **D**" } },
      { id: id(2), content: image(2).content },
      { id: id(3), content: { kind: "text", markdown: "* slower\n* faster" } },
    ]);
  });

  it("ends with a paragraph to type into, which is not saved when empty", () => {
    const doc = blocksToDoc([image(1)]);
    expect(doc.lastChild?.type).toBe(N.paragraph);
    expect(docToBlocks(doc, savedIds([])).blocks).toHaveLength(1);
  });

  it("gives duplicated media a fresh identity", () => {
    const img = blocksToDoc([image(1)]).firstChild;
    if (!img) throw new Error("no media node");
    const doc = N.doc.create(null, [img, img.type.create({ ...img.attrs, localKey: "copy" })]);
    const { blocks, unsaved } = docToBlocks(doc, savedIds([image(1)]));
    expect(blocks.map((b) => b.id)).toEqual([id(1), undefined]);
    expect(unsaved).toEqual([{ localKey: "copy", index: 1 }]);
  });

  it("saves media whose block is gone (undo, or yanked from another idea) as a new block", () => {
    const doc = blocksToDoc([image(1)]);
    const { blocks, unsaved } = docToBlocks(doc, savedIds([text(2, "all that is left")]));
    expect(blocks).toEqual([{ content: image(1).content }]);
    expect(unsaved).toHaveLength(1);
  });

  it("splits text around pending uploads and skips them", () => {
    const p = (s: string) => N.paragraph.create(null, schema.text(s));
    const doc = N.doc.create(null, [p("before"), N.pending.create({ key: 1 }), p("after")]);
    const { blocks } = docToBlocks(doc, savedIds([text(7, "")]));
    expect(blocks).toEqual([
      { id: id(7), content: { kind: "text", markdown: "before" } },
      { content: { kind: "text", markdown: "after" } },
    ]);
  });

  it("never nests media inside lists or quotes", () => {
    expect(N.blockquote.contentMatch.matchType(N.media)).toBeNull();
    expect(N.blockquote.contentMatch.matchType(N.pending)).toBeNull();
    expect(N.list_item.contentMatch.matchType(N.paragraph)?.matchType(N.media)).toBeNull();
    expect(N.doc.contentMatch.matchType(N.media)).not.toBeNull();
    expect(N.doc.contentMatch.matchType(N.pending)).not.toBeNull();
  });

  it("ignores markdown image and html syntax in text", () => {
    const doc = blocksToDoc([text(1, "![x](http://evil) <b>hi</b>")]);
    expect(doc.textContent).toContain("<b>hi</b>");
    let images = 0;
    doc.descendants((n) => {
      if (n.type.name === "image") images++;
    });
    expect(images).toBe(0);
  });

  it("detects empty documents", () => {
    expect(isEmptyDoc(blocksToDoc([]))).toBe(true);
    expect(isEmptyDoc(blocksToDoc([text(1, "x")]))).toBe(false);
    expect(isEmptyDoc(blocksToDoc([image(1)]))).toBe(false);
  });
});
