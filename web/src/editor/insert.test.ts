import { EditorState } from "prosemirror-state";
import { describe, expect, it } from "vitest";
import { insertTopLevel } from "./insert";
import { N, schema } from "./schema";

const p = (s: string) => N.paragraph.create(null, s ? schema.text(s) : null);
const pending = () => N.pending.create({ key: 1 });

function shape(state: EditorState, pos: number) {
  const tr = insertTopLevel(state.tr, pos, [pending()]);
  const names: string[] = [];
  tr.doc.forEach((n) => {
    names.push(n.type === N.pending ? "pending" : `${n.type.name}:${n.textContent}`);
  });
  return { names, cursor: tr.selection.from, doc: tr.doc };
}

describe("insertTopLevel", () => {
  const state = EditorState.create({
    schema,
    doc: N.doc.create(null, [p("hello world"), p("next")]),
  });

  it("splits a paragraph at the cursor", () => {
    expect(shape(state, 6).names).toEqual([
      "paragraph:hello",
      "pending",
      "paragraph: world",
      "paragraph:next",
    ]);
  });

  it("goes before or after a paragraph at its edges", () => {
    expect(shape(state, 1).names).toEqual(["pending", "paragraph:hello world", "paragraph:next"]);
    expect(shape(state, 12).names).toEqual(["paragraph:hello world", "pending", "paragraph:next"]);
  });

  it("leaves lists and quotes intact", () => {
    const list = N.bullet_list.create(null, [N.list_item.create(null, [p("item")])]);
    const s = EditorState.create({ schema, doc: N.doc.create(null, [list, p("after")]) });
    expect(shape(s, 4).names).toEqual(["bullet_list:item", "pending", "paragraph:after"]);
  });

  it("puts the cursor after the inserted node", () => {
    const { cursor, doc } = shape(state, 6);
    expect(doc.resolve(cursor).parent.textContent).toBe(" world");
  });

  it("creates a line to type on when inserting at the very end", () => {
    const s = EditorState.create({ schema, doc: N.doc.create(null, [p("last")]) });
    const { names, cursor, doc } = shape(s, 5);
    expect(names).toEqual(["paragraph:last", "pending", "paragraph:"]);
    expect(doc.resolve(cursor).parent.type).toBe(N.paragraph);
    expect(doc.resolve(cursor).index(0)).toBe(2);
  });
});

describe("list markers inside lists", () => {
  it("don't nest a new list", async () => {
    const { EditorView } = await import("prosemirror-view");
    const { editorPlugins } = await import("./setup");
    const list = N.bullet_list.create(null, [N.list_item.create(null, [p("")])]);
    const state = EditorState.create({
      schema,
      doc: N.doc.create(null, [list]),
      plugins: editorPlugins({ onEscape: () => {} }),
    });
    const view = new EditorView(document.createElement("div"), { state });
    view.dispatch(
      view.state.tr.setSelection(EditorState.create({ schema, doc: view.state.doc }).selection),
    );
    // Simulate typing "- " the way input rules see it.
    const from = 3;
    let handled = false;
    view.someProp("handleTextInput", (f) => {
      handled = handled || f(view, from, from, "-", () => view.state.tr) || false;
    });
    view.dispatch(view.state.tr.insertText("-", from));
    view.someProp("handleTextInput", (f) => {
      handled = f(view, from + 1, from + 1, " ", () => view.state.tr) || handled;
    });
    expect(handled).toBe(true);
    let lists = 0;
    view.state.doc.descendants((n) => {
      if (n.type === N.bullet_list) lists++;
    });
    expect(lists).toBe(1);
    expect(view.state.doc.textContent).toBe("");
    view.destroy();
  });
});

describe("deleting an empty paragraph", () => {
  it("works at the very top, above media, with Backspace and Delete", async () => {
    const { TextSelection } = await import("prosemirror-state");
    const { deleteEmptyParagraph } = await import("./setup");
    const media = N.media.create({ blockId: null, content: { kind: "audio" }, localKey: "x" });
    for (const dir of [-1, 1] as const) {
      const doc = N.doc.create(null, [p(""), media, p("after")]);
      let state = EditorState.create({ schema, doc });
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1)));
      let next: EditorState | null = null;
      expect(deleteEmptyParagraph(dir)(state, (tr) => (next = state.apply(tr)))).toBe(true);
      const after = next as unknown as EditorState;
      expect(after.doc.firstChild?.type).toBe(N.media);
      expect(after.doc.childCount).toBe(2);
    }
  });

  it("never empties the document", async () => {
    const { deleteEmptyParagraph } = await import("./setup");
    const state = EditorState.create({ schema, doc: N.doc.create(null, [p("")]) });
    expect(deleteEmptyParagraph(-1)(state)).toBe(false);
  });
});

describe("trailing paragraph", () => {
  it("is appended whenever the document would end in something else", async () => {
    const { trailingParagraph } = await import("./setup");
    const media = N.media.create({ blockId: null, content: { kind: "audio" }, localKey: "t" });
    let state = EditorState.create({
      schema,
      doc: N.doc.create(null, [p("text")]),
      plugins: [trailingParagraph],
    });
    // Insert media at the very end, after the last paragraph.
    state = state.apply(state.tr.insert(state.doc.content.size, media));
    expect(state.doc.lastChild?.type).toBe(N.paragraph);
    expect(state.doc.childCount).toBe(3);
    // A document that already ends in a paragraph is left alone.
    const plain = EditorState.create({
      schema,
      doc: N.doc.create(null, [p("a")]),
      plugins: [trailingParagraph],
    });
    expect(plain.apply(plain.tr.insertText("b", 2)).doc.childCount).toBe(1);
  });
});

describe("insert-mode cursor placement", () => {
  it("puts the cursor at the start or end of a block, or on a new line around it", async () => {
    const { insertSelection } = await import("./blocks");
    const media = N.media.create({ blockId: null, content: { kind: "audio" }, localKey: "q" });
    const state = EditorState.create({
      schema,
      doc: N.doc.create(null, [p("one"), media, p("two")]),
    });
    const text = (tr: ReturnType<typeof state.tr.setMeta>) => tr.selection.$head.parent.textContent;
    expect(insertSelection(state.tr, 0, "start").selection.from).toBe(1);
    expect(insertSelection(state.tr, 0, "end").selection.from).toBe(4);
    expect(text(insertSelection(state.tr, 2, "end"))).toBe("two");
    // From a media block, "start" lands in the next text.
    expect(text(insertSelection(state.tr, 1, "start"))).toBe("two");
    const below = insertSelection(state.tr, 0, "below");
    expect(below.doc.childCount).toBe(4);
    expect(below.doc.child(1).type).toBe(N.paragraph);
    expect(below.selection.$head.index(0)).toBe(1);
    const above = insertSelection(state.tr, 2, "above");
    expect(above.selection.$head.index(0)).toBe(2);
    expect(above.doc.child(3).textContent).toBe("two");
  });

  it("maps positions to blocks", async () => {
    const { blockIndexAt, blockPos } = await import("./blocks");
    const doc = N.doc.create(null, [p("one"), p("two")]);
    expect(blockPos(doc, 1)).toBe(5);
    expect(blockIndexAt(doc, 6)).toBe(1);
    expect(blockIndexAt(doc, 2)).toBe(0);
  });
});
