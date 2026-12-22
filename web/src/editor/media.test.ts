import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import type { BlobHash, BlockContent } from "../api/types";
import { N, parseMediaContent, schema } from "./schema";
import { distinctMedia } from "./setup";

const blob = "a".repeat(64) as BlobHash;

describe("media nodes", () => {
  it("of every kind survive the clipboard", () => {
    const contents: BlockContent[] = [
      { kind: "image", blob, width: 1, height: 1 },
      { kind: "audio", blob, duration_ms: 1 },
      { kind: "video", blob, duration_ms: 1, width: 1, height: 1 },
      { kind: "file", blob, name: "a.txt", mime: "text/plain", size: 1 },
    ];
    for (const c of contents) expect(parseMediaContent(c)).toBe(c);
    expect(parseMediaContent({ kind: "script", blob })).toBeNull();
  });

  it("get their own identity when duplicated", () => {
    const content: BlockContent = { kind: "image", blob, width: 1, height: 1 };
    const media = N.media.create({ blockId: "x", localKey: "k", content });
    const doc = N.doc.create(null, [media, N.paragraph.create()]);
    const state = EditorState.create({ schema, doc, plugins: [distinctMedia] });
    const next = state.apply(state.tr.insert(media.nodeSize, media)).doc;
    expect(next.child(0).attrs["blockId"]).toBe("x");
    expect(next.child(1).attrs["blockId"]).toBeNull();
    expect(next.child(1).attrs["localKey"]).not.toBe("k");
  });
});
