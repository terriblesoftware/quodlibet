import { describe, expect, it } from "vitest";
import { lineChars, runLine, selFromCaret } from "./line";

const at = (i: number) => ({ anchor: i, head: i });
/** The selected text, with the end of the line as "⏎". */
const selected = (text: string, sel: { anchor: number; head: number }) =>
  lineChars(text)
    .slice(Math.min(sel.anchor, sel.head), Math.max(sel.anchor, sel.head) + 1)
    .map((c) => (c.kind === "eol" ? "⏎" : c.c))
    .join("");

describe("helix line", () => {
  const text = "melody & !done";

  it("moves by words like the editor", () => {
    const r = runLine({ text, sel: at(0) }, "wordNext", 1, false, "");
    expect(selected(text, r.sel)).toBe("melody ");
    const r2 = runLine(r, "wordNext", 1, false, "");
    expect(selected(text, r2.sel)).toBe("& ");
    const r3 = runLine({ text, sel: at(0) }, "WORDEnd", 2, false, "");
    expect(selected(text, r3.sel)).toBe(" &");
  });

  it("selects the whole line and goes to its ends", () => {
    expect(selected(text, runLine({ text, sel: at(3) }, "selectAll", 1, false, "").sel)).toBe(
      `${text}⏎`,
    );
    expect(runLine({ text, sel: at(3) }, "lineEnd", 1, false, "").sel.head).toBe(text.length - 1);
    expect(runLine({ text, sel: at(3) }, "lineStart", 1, false, "").sel.head).toBe(0);
  });

  it("extends in select mode", () => {
    const r = runLine({ text, sel: at(0) }, "right", 3, true, "");
    expect(selected(text, r.sel)).toBe("melo");
  });

  it("deletes, changes, yanks and pastes", () => {
    const sel = runLine({ text, sel: at(0) }, "wordNext", 1, false, "").sel; // "melody "
    const d = runLine({ text, sel }, "delete", 1, false, "");
    expect(d.text).toBe("& !done");
    expect(d.yanked).toBe("melody ");
    const c = runLine({ text, sel }, "change", 1, false, "");
    expect(c.insertAt).toBe(0);
    const p = runLine({ text: "& !done", sel: at(6) }, "pasteAfter", 1, false, " | drums");
    expect(p.text).toBe("& !done | drums");
    expect(selected(p.text, p.sel)).toBe(" | drums");
    const P = runLine({ text: "done", sel: at(0) }, "pasteBefore", 1, false, "!");
    expect(P.text).toBe("!done");
  });

  it("places the insert caret before, after, or at the line's ends", () => {
    const s = { text, sel: { anchor: 0, head: 5 } }; // "melody"
    expect(runLine(s, "insertBefore", 1, false, "").insertAt).toBe(0);
    expect(runLine(s, "insertAfter", 1, false, "").insertAt).toBe(6);
    expect(runLine(s, "insertLineEnd", 1, false, "").insertAt).toBe(text.length);
  });

  it("A can add a space first, so the next tag can be typed right away", () => {
    const append = (t: string) =>
      runLine({ text: t, sel: at(0) }, "insertLineEnd", 1, false, "", { spaceBeforeAppend: true });
    expect(append("melody")).toMatchObject({ text: "melody ", insertAt: 7 });
    expect(append("melody ")).toMatchObject({ text: "melody ", insertAt: 7 });
    expect(append("")).toMatchObject({ text: "", insertAt: 0 });
    // Without the option, A just goes to the end.
    expect(runLine({ text: "melody", sel: at(0) }, "insertLineEnd", 1, false, "")).toMatchObject({
      text: "melody",
      insertAt: 6,
    });
  });

  it("leaves insert mode on the character before the caret", () => {
    expect(selFromCaret("abc", 3)).toEqual(at(2));
    expect(selFromCaret("abc", 0)).toEqual(at(0));
    expect(selFromCaret("", 0)).toEqual(at(0));
  });

  it("works on empty text", () => {
    const r = runLine({ text: "", sel: at(0) }, "wordNext", 3, false, "");
    expect(r.sel).toEqual(at(0));
    expect(runLine({ text: "", sel: at(0) }, "delete", 1, false, "").text).toBe("");
  });
});
