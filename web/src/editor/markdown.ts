// Text blocks are stored as Markdown. What is written here has to be read back as exactly the
// same document (`roundtrip.test.ts`), which prosemirror-markdown's own serializer doesn't
// manage for all text: `&amp;`, `1) x`, or bold right next to a letter came back different.
//
// Not kept, because Markdown has no way to say it: empty paragraphs next to other text, and
// white space at the edges of a line.
import MarkdownIt from "markdown-it";
import {
  defaultMarkdownParser,
  defaultMarkdownSerializer,
  MarkdownParser,
  MarkdownSerializer,
} from "prosemirror-markdown";
import { Fragment, type Mark, type Node } from "prosemirror-model";
import { M, N, schema } from "./schema";

const { image: _imageToken, ...tokens } = defaultMarkdownParser.tokens;
const { image: _imageNode, ...serializerNodes } = defaultMarkdownSerializer.nodes;

export const markdownParser = new MarkdownParser(
  schema,
  // Raw HTML and image syntax are not part of a text block.
  new MarkdownIt("commonmark", { html: false }).disable("image"),
  tokens,
);

/** A stretch of text with the same marks, or a line break. */
type Piece = { text: string | null; marks: readonly Mark[] };

/** What the line is made of: escaped text, delimiters of em/strong, or anything else as is. */
type Token =
  | { kind: "text"; text: string; encodeFirst: boolean; encodeLast: boolean }
  | { kind: "delimiter"; open: boolean; run: Run }
  | { kind: "raw"; text: string };
type Run = { mark: Mark; chars: string };

const isEmphasis = (m: Mark) => m.type === M.em || m.type === M.strong;
const isCode = (m: Mark) => m.type === M.code;
const isSpace = (p: Piece) => p.text !== null && !p.text.trim() && !p.marks.some(isCode);

/** The paragraph's pieces, with white space removed where it has no meaning. */
function piecesOf(node: Node): Piece[] {
  let pieces: Piece[] = [];
  node.forEach((n) => {
    if (!n.isText) pieces.push({ text: null, marks: [] });
    // White space gets pieces of its own, so that it can lose its marks below.
    else {
      const code = n.marks.some(isCode);
      for (const text of code ? [n.text ?? ""] : (n.text ?? "").split(/(\s+)/)) {
        if (text) pieces.push({ text: text.replace(/\r?\n/g, " "), marks: n.marks });
      }
    }
  });
  const isBreak = (p: Piece | undefined) => !p || p.text === null;
  // At the edges of a line.
  for (;;) {
    const kept = pieces.filter(
      (p, i) => !(isSpace(p) && (isBreak(pieces[i - 1]) || isBreak(pieces[i + 1]))),
    );
    if (kept.length === pieces.length) break;
    pieces = kept;
  }
  while (pieces.length > 0 && isBreak(pieces[0])) pieces.shift();
  while (pieces.length > 0 && isBreak(pieces.at(-1))) pieces.pop();
  // Emphasis can't start or end with a space: it only stays on spaces between marked words.
  return pieces.map((p, i) =>
    isSpace(p)
      ? {
          text: p.text,
          marks: p.marks.filter(
            (m) => m.isInSet(pieces[i - 1]?.marks ?? []) && m.isInSet(pieces[i + 1]?.marks ?? []),
          ),
        }
      : p,
  );
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((s) => s.length));
  const fence = "`".repeat(longest + 1);
  // One space on both sides is taken off again when read.
  const pad = /^`|`$|^ .*\S.* $/.test(text) ? " " : "";
  return fence + pad + text + pad + fence;
}

const ENTITY = /&(?=#\d+;|#x[\da-f]+;|[a-z][a-z\d]*;)/gi;

function escapeText(text: string): string {
  return text
    .replace(/[\\`*[\]~]/g, "\\$&")
    .replace(/_/g, (_, i: number) =>
      // Harmless inside a word (the outermost characters may still be encoded).
      /[a-z\d]{2}_[a-z\d]{2}/i.test(text.slice(Math.max(0, i - 2), i + 3)) ? "_" : "\\_",
    )
    .replace(/<(?=[a-z/!?])/gi, "\\<")
    .replace(ENTITY, "\\&");
}

function linkEnd(mark: Mark): string {
  const quote = (s: string) => s.replace(/[\\<>"]/g, "\\$&").replace(ENTITY, "\\&");
  const href = String(mark.attrs["href"]);
  const target = /[\s()<>\\]|^$/.test(href) ? `<${quote(href)}>` : href.replace(ENTITY, "\\&");
  const title = mark.attrs["title"] ? ` "${quote(String(mark.attrs["title"]))}"` : "";
  return `](${target}${title})`;
}

/** Splits the pieces into tokens, opening and closing marks so that they nest. */
function tokenize(pieces: readonly Piece[]): Token[] {
  const out: Token[] = [];
  const active: Run[] = [];
  /** How many pieces from `i` on have the mark. */
  const reach = (mark: Mark, i: number) => {
    let end = i;
    while (end < pieces.length && mark.isInSet(pieces[end]?.marks ?? [])) end++;
    return end - i;
  };
  for (let i = 0; i <= pieces.length; i++) {
    const piece = pieces[i];
    let marks = (piece?.marks ?? []).filter((m) => !isCode(m));
    if (piece && isSpace(piece)) {
      // Emphasis opens and closes next to words only: on a space it neither starts, nor stays
      // if it would have to be closed (to nest properly) right after.
      const next = pieces[i + 1]?.marks ?? [];
      const ending = active.findIndex((run) => !run.mark.isInSet(next));
      const staying = ending < 0 ? active : active.slice(0, ending);
      marks = marks.filter((m) => !isEmphasis(m) || staying.some((run) => run.mark.eq(m)));
    }
    while (active.some((run) => !run.mark.isInSet(marks))) {
      const run = active.pop();
      if (!run) break;
      if (isEmphasis(run.mark)) out.push({ kind: "delimiter", open: false, run });
      else out.push({ kind: "raw", text: linkEnd(run.mark) });
    }
    if (!piece) break;
    const opening = marks
      .filter((m) => !active.some((run) => run.mark.eq(m)))
      .sort((a, b) => reach(b, i) - reach(a, i));
    for (const mark of opening) {
      const run: Run = { mark, chars: mark.type === M.strong ? "**" : "*" };
      active.push(run);
      if (isEmphasis(mark)) out.push({ kind: "delimiter", open: true, run });
      else out.push({ kind: "raw", text: "[" });
    }
    const last = out.at(-1);
    if (piece.text === null) out.push({ kind: "raw", text: "\\\n" });
    else if (piece.marks.some(isCode)) out.push({ kind: "raw", text: codeSpan(piece.text) });
    else if (last?.kind === "text") last.text += piece.text;
    else out.push({ kind: "text", text: piece.text, encodeFirst: false, encodeLast: false });
  }
  return out;
}

/**
 * Whether `*` counts as opening or closing depends on the characters around it. Where a letter
 * is in the way, it is written as a character reference (`&#97;`), which counts as punctuation.
 */
function settleDelimiters(tokens: readonly Token[]) {
  // `*` right next to `**` would be ambiguous.
  tokens.forEach((t, i) => {
    if (t.kind !== "delimiter" || t.run.mark.type !== M.em) return;
    if (tokens[i - 1]?.kind === "delimiter" || tokens[i + 1]?.kind === "delimiter") {
      t.run.chars = "_";
    }
  });
  // Twice: a letter that gets encoded no longer counts as one for the mark on its other side.
  for (let pass = 0; pass < 2; pass++) {
    tokens.forEach((t, i) => {
      if (t.kind !== "delimiter") return;
      const inner = tokens[t.open ? i + 1 : i - 1];
      const outer = tokens[t.open ? i - 1 : i + 1];
      if (outer?.kind !== "text") return;
      const plain = inner?.kind === "text" && !inner.encodeFirst && !inner.encodeLast;
      const innerChar = plain ? inner.text.at(t.open ? 0 : -1) : undefined;
      if (t.run.chars !== "_" && innerChar && /[\p{L}\p{N}]/u.test(innerChar)) return;
      if (/[\s!-/:-@[-`{-~]/.test(outer.text.at(t.open ? -1 : 0) ?? " ")) return;
      if (t.open) outer.encodeLast = true;
      else outer.encodeFirst = true;
    });
  }
}

function renderText(t: Token & { kind: "text" }): string {
  const chars = Array.from(t.text);
  const encode = (c: string | undefined) => (c ? `&#${c.codePointAt(0)};` : "");
  const first = t.encodeFirst ? encode(chars.shift()) : "";
  const last = t.encodeLast ? encode(chars.pop()) : "";
  return first + escapeText(chars.join("")) + last;
}

function inline(node: Node): string {
  const tokens = tokenize(piecesOf(node));
  settleDelimiters(tokens);
  let out = "";
  for (const t of tokens) {
    out += t.kind === "text" ? renderText(t) : t.kind === "raw" ? t.text : t.run.chars;
  }
  return out;
}

/** Escapes what would start another kind of block. */
const escapeLineStart = (line: string) =>
  line
    .replace(/^[-+=>]/, "\\$&")
    .replace(/^#{1,6}(?=\s|$)/, "\\$&")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");

/** Lists of the same kind right after each other need different markers to stay apart. */
function alternate(node: Node, parent: Node, index: number): boolean {
  let before = 0;
  while (index - before > 0 && parent.child(index - before - 1).type === node.type) before++;
  return before % 2 === 1;
}

const serializer = new MarkdownSerializer(
  {
    ...serializerNodes,
    paragraph(state, node) {
      state.text(inline(node).split("\n").map(escapeLineStart).join("\n"), false);
      state.closeBlock(node);
    },
    heading(state, node) {
      state.write(`${"#".repeat(node.attrs["level"])} `);
      // (Trailing `#`s would be taken as decoration.)
      state.text(inline(node).replace(/(^|\s)(#+)$/, "$1\\$2"), false);
      state.closeBlock(node);
    },
    bullet_list(state, node, parent, index) {
      const marker = alternate(node, parent, index) ? "+ " : "* ";
      state.renderList(node, "  ", () => marker);
    },
    ordered_list(state, node, parent, index) {
      const start = Number(node.attrs["order"] ?? 1);
      const end = alternate(node, parent, index) ? ")" : ".";
      const width = String(start + node.childCount - 1).length + 2;
      state.renderList(node, " ".repeat(width), (i) => `${start + i}${end}`.padEnd(width));
    },
  },
  defaultMarkdownSerializer.marks,
);

/** Without the empty paragraphs that have something next to them. */
function tidy(node: Node): Node {
  if (node.isTextblock || node.isLeaf) return node;
  const kids: Node[] = [];
  node.forEach((n) => {
    if (n.type !== N.paragraph || piecesOf(n).length > 0) kids.push(tidy(n));
  });
  const first = node.firstChild;
  return node.copy(Fragment.from(kids.length === 0 && first ? first : kids));
}

export const toMarkdown = (doc: Node): string => serializer.serialize(tidy(doc)).trim();
