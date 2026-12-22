import { describe, expect, it } from "vitest";
import { N, schema } from "../schema";
import {
  charAt,
  chars,
  lineEnd,
  lineStart,
  nextWordEnd,
  nextWordStart,
  prevWordStart,
  selectLine,
  selRange,
} from "./model";

const p = (s: string) => N.paragraph.create(null, s ? schema.text(s) : null);
const media = () => N.media.create({ blockId: null, content: { kind: "audio" }, localKey: "k" });
const docOf = (...nodes: ReturnType<typeof p>[]) => N.doc.create(null, nodes);
/** The selected text, with line ends as "⏎" and media as "▣". */
const text = (cs: ReturnType<typeof chars>, a: number, b: number) =>
  cs
    .slice(Math.min(a, b), Math.max(a, b) + 1)
    .map((c) => (c.kind === "eol" ? "⏎" : c.kind === "atom" ? "▣" : c.c))
    .join("");

describe("character model", () => {
  it("flattens text, line ends and media", () => {
    const cs = chars(docOf(p("ab"), media(), p("")));
    expect(cs.map((c) => c.kind)).toEqual(["text", "text", "eol", "atom", "eol"]);
    expect(cs.map((c) => c.line)).toEqual([0, 0, 0, 1, 2]);
    expect(cs.map((c) => c.pos)).toEqual([1, 2, 3, 4, 6]);
    expect(charAt(cs, 2)).toBe(1);
    expect(charAt(cs, 3)).toBe(2);
  });

  it("treats a surrogate pair as one character", () => {
    const cs = chars(docOf(p("a🎸b")));
    expect(cs.map((c) => c.c)).toEqual(["a", "🎸", "b", "\n"]);
    expect(cs[1]?.size).toBe(2);
  });
});

describe("word motions (Helix semantics)", () => {
  const cs = chars(docOf(p("one two, three"), p("four")));
  //                      0123456789...
  it("w selects the word and the space after it", () => {
    const s = nextWordStart(cs, 0, false);
    expect(text(cs, s.anchor, s.head)).toBe("one ");
    const s2 = nextWordStart(cs, s.head, false);
    expect(text(cs, s2.anchor, s2.head)).toBe("two");
    const s3 = nextWordStart(cs, s2.head, false);
    expect(text(cs, s3.anchor, s3.head)).toBe(", ");
  });

  it("W treats punctuation as part of the word", () => {
    const s = nextWordStart(cs, 4, true);
    expect(text(cs, s.anchor, s.head)).toBe("two, ");
  });

  it("e selects to the end of the word, crossing line ends", () => {
    const s = nextWordEnd(cs, 0, false);
    expect(text(cs, s.anchor, s.head)).toBe("one");
    const last = nextWordEnd(cs, 13, false); // from the last "e" of "three"
    expect(text(cs, last.anchor, last.head)).toBe("⏎four");
  });

  it("b selects back to the start of the word", () => {
    const s = prevWordStart(cs, 6, false); // on "o" of "two"
    expect(text(cs, s.anchor, s.head)).toBe("two");
    expect(s.head).toBeLessThan(s.anchor);
    const s2 = prevWordStart(cs, s.head, false);
    expect(text(cs, s2.anchor, s2.head)).toBe("one ");
  });

  it("treats media as its own word", () => {
    const m = chars(docOf(p("a"), media(), p("b")));
    // On the last character of a word (here a one-letter word), w starts after it.
    const s = nextWordStart(m, 0, false);
    expect(text(m, s.anchor, s.head)).toBe("⏎");
    const s2 = nextWordStart(m, s.head, false);
    expect(text(m, s2.anchor, s2.head)).toBe("▣"); // media is a whole line: no line end after it
  });
});

describe("lines", () => {
  const cs = chars(docOf(p("first line"), p(""), p("third")));

  it("gh / gl go to the start and end of the line", () => {
    expect(lineStart(cs, 5)).toBe(0);
    expect(text(cs, lineEnd(cs, 0), lineEnd(cs, 0))).toBe("e");
    expect(cs[lineEnd(cs, 11)]?.kind).toBe("eol"); // the empty line
  });

  it("x selects the line, and again extends to the next", () => {
    const s = selectLine(cs, { anchor: 3, head: 3 }, 1);
    expect(text(cs, s.anchor, s.head)).toBe("first line⏎");
    const s2 = selectLine(cs, s, 1);
    expect(text(cs, s2.anchor, s2.head)).toBe("first line⏎⏎");
    expect(
      text(cs, ...(Object.values(selectLine(cs, { anchor: 3, head: 3 }, 3)) as [number, number])),
    ).toBe("first line⏎⏎third⏎");
  });

  it("a selected line end joins lines when deleted", () => {
    const d = docOf(p("ab"), p("cd"));
    const c = chars(d);
    expect(selRange(c, { anchor: 1, head: 2 }, d.content.size)).toEqual({ from: 2, to: 5 });
    // The final line end has nothing after it.
    expect(selRange(c, { anchor: 5, head: 5 }, d.content.size)).toEqual({ from: 7, to: 7 });
  });
});
