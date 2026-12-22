// Whatever can be typed must come back the same after saving and reopening.
import type { Mark, Node } from "prosemirror-model";
import { describe, expect, it } from "vitest";
import type { Block, BlockId } from "../api/types";
import { blocksToDoc, docToBlocks, savedIds } from "./convert";
import { M, N, schema } from "./schema";

const at = "2026-01-01T00:00:00Z";

/** What the document is after saving and opening it again. */
function reopen(doc: Node): Node {
  const { blocks } = docToBlocks(doc, savedIds([]));
  return blocksToDoc(
    blocks.map(
      (b, i): Block => ({
        id: `${i}` as BlockId,
        content: b.content,
        created_at: at,
        updated_at: at,
      }),
    ),
  );
}

/**
 * The document as nested brackets. Left out, because Markdown can't express it and nobody
 * would miss it: white space at the edges of a line, and empty paragraphs.
 */
function show(node: Node): string {
  if (node.isTextblock && node.type !== N.code_block) {
    const lines: { c: string; m: string }[][] = [[]];
    node.forEach((n) => {
      if (n.type === N.hard_break) lines.push([]);
      const m = n.marks.map((x) => x.type.name[0] + (x.attrs["href"] ?? "")).join("");
      // (Whether a space is bold can't be seen.)
      for (const c of n.text ?? "") lines.at(-1)?.push({ c, m: /\s/.test(c) ? "" : m });
    });
    const trimmed = lines.map((l) => {
      let [a, b] = [0, l.length];
      while (a < b && /\s/.test(l[a]?.c ?? "")) a++;
      while (b > a && /\s/.test(l[b - 1]?.c ?? "")) b--;
      return l
        .slice(a, b)
        .map(({ c, m }) => (m ? `${c}{${m}}` : c))
        .join("");
    });
    while (trimmed.length > 0 && !trimmed[0]) trimmed.shift();
    while (trimmed.length > 0 && !trimmed.at(-1)) trimmed.pop();
    const level = node.type === N.heading ? node.attrs["level"] : "";
    return `${node.type.name[0]}${level}(${trimmed.join("⏎")})`;
  }
  if (node.type === N.code_block) return `code(${JSON.stringify(node.textContent)})`;
  let kids: string[] = [];
  node.forEach((n) => {
    kids.push(show(n));
  });
  const kept = kids.filter((k) => k !== "p()");
  kids = kept.length > 0 || node.type === N.doc ? kept : ["p()"];
  const order = node.type === N.ordered_list ? node.attrs["order"] : "";
  return `${node.type.name}${order}(${kids.join(", ")})`;
}

/** A small deterministic random generator (mulberry32). */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, pick: <T>(xs: readonly T[]): T => xs[int(xs.length)] as T };
}
type Random = ReturnType<typeof random>;

const WORDS = [
  "melody",
  "a",
  "I",
  "x_y_z",
  "2*3*4",
  "#tag",
  "# not a heading",
  "1. not a list",
  "1) no",
  "- dash",
  "+ plus",
  "* star",
  "> quote",
  "---",
  "===",
  "***",
  "```",
  "~~~",
  "`",
  "``",
  "\\",
  "\\*",
  "<b>",
  "<!-- c -->",
  "&amp;",
  "&",
  "[link](x)",
  "[a]",
  "![i](u)",
  "http://e.org/a_b_c",
  "<http://e.org>",
  "|a|b|",
  "å",
  "😀",
  "!",
  "(",
  ")",
  "_",
  "__",
  "*",
  "**",
  "  ",
  " ",
  "\t",
  "C#",
  "F♯",
  ":",
  "[1]: x",
  "$5",
  "~",
  "~~no~~",
  "a@b.c",
  "'",
  '"',
  "...",
  "–",
];
const line = (r: Random) =>
  Array.from({ length: 1 + r.int(4) }, () => r.pick(WORDS)).join(r.pick(["", " "]));

const link = schema.mark("link", { href: "" }).type;
const HREFS = ["http://e.org/a_b?c=1&amp;d", "x", "a(b", "a)b", "/a%20b", "#"];

function inline(r: Random): Node[] {
  return Array.from({ length: r.int(6) }, () => {
    let marks: readonly Mark[] = [];
    for (const type of [M.strong, M.em, M.code]) {
      if (r.int(4) === 0) marks = type.create().addToSet(marks);
    }
    if (r.int(10) === 0) marks = link.create({ href: r.pick(HREFS) }).addToSet(marks);
    if (r.int(8) === 0) return N.hard_break.create();
    return schema.text(line(r), marks);
  });
}
function block(r: Random, depth: number): Node {
  const kids = (type: typeof N.list_item) =>
    Array.from({ length: 1 + r.int(3) }, () =>
      type.create(null, [paragraph(r), ...(r.int(3) ? [] : [block(r, depth + 1)])]),
    );
  switch (r.int(depth > 2 ? 4 : 8)) {
    case 4:
      return N.bullet_list.create(null, kids(N.list_item));
    case 5:
      return N.ordered_list.create({ order: 1 + r.int(12) }, kids(N.list_item));
    case 6:
      return N.blockquote.create(
        null,
        Array.from({ length: 1 + r.int(2) }, () => block(r, depth + 1)),
      );
    case 3:
      return N.code_block.create(null, schema.text([line(r), line(r)].join("\n")));
    case 2:
      return N.heading.create(
        { level: 1 + r.int(3) },
        inline(r).filter((n) => n.isText),
      );
    default:
      return paragraph(r);
  }
}
const paragraph = (r: Random) => N.paragraph.create(null, inline(r));

describe("saving and reopening", () => {
  it("keeps random documents as they are", () => {
    const wrong: string[] = [];
    let n = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const r = random(seed);
      const doc = N.doc.create(
        null,
        Array.from({ length: 1 + r.int(3) }, () => block(r, 0)),
      );
      doc.check();
      const before = show(doc);
      const after = show(reopen(doc));
      if (before !== after) {
        n++;
        wrong.push(
          `${before}\n  -> ${after}\n  md ${JSON.stringify(docToBlocks(doc, savedIds([])).blocks.map((b) => b.content))}`,
        );
      }
    }
    wrong.sort((a, b) => a.length - b.length);
    expect(
      `${n}\n${[...new Map(wrong.map((w) => [w.split("\n")[0], w])).values()].slice(0, 70).join("\n")}`,
    ).toBe("0\n");
  });
});
