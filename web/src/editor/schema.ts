// The document schema: CommonMark's text nodes (from prosemirror-markdown, minus inline
// images) plus two block-level atoms:
//   media   — an image/audio/video block, carrying its BlockContent and (once saved) its id
//   pending — a placeholder for a file that is still being captured

import { schema as markdownSchema } from "prosemirror-markdown";
import { type NodeSpec, Schema } from "prosemirror-model";
import type { BlockContent } from "../api/types";

let localKeys = 0;
/** A client-only identity for media nodes, used to attach server ids after a save. */
export const nextLocalKey = () => `m${++localKeys}`;

const MEDIA_KINDS = new Set(["image", "audio", "video", "file"]);

/** Validates media content arriving through the clipboard (it is otherwise untrusted). */
export function parseMediaContent(raw: unknown): BlockContent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind = (raw as Record<string, unknown>)["kind"];
  const blob = (raw as Record<string, unknown>)["blob"];
  if (typeof kind !== "string" || !MEDIA_KINDS.has(kind)) return null;
  if (typeof blob !== "string" || !/^[0-9a-f]{64}$/.test(blob)) return null;
  return raw as BlockContent;
}

// Media and placeholders form their own group, which only the document itself may contain:
// they can never end up inside a list or a quote (where text-run serialization can't hold them).
const media: NodeSpec = {
  group: "toplevel",
  atom: true,
  selectable: true,
  draggable: true,
  attrs: {
    /** The saved block's id, or null until the first save after insertion. */
    blockId: { default: null },
    content: {},
    localKey: { default: null },
  },
  toDOM: (node) => ["div", { "data-media": JSON.stringify(node.attrs["content"]) }],
  parseDOM: [
    {
      tag: "div[data-media]",
      getAttrs(dom) {
        try {
          const content = parseMediaContent(
            JSON.parse((dom as HTMLElement).dataset["media"] ?? ""),
          );
          // Pasted copies become new blocks.
          return content ? { content, blockId: null, localKey: nextLocalKey() } : false;
        } catch {
          return false;
        }
      },
    },
  ],
};

const pending: NodeSpec = {
  group: "toplevel",
  atom: true,
  selectable: true,
  attrs: { key: {} },
  // Never parsed back: a copied placeholder must not resurrect an upload.
  toDOM: () => ["div", { class: "pending" }],
};

/** The markdown schema without inline images (content expressions included). */
function withoutImages() {
  let nodes = markdownSchema.spec.nodes.remove("image");
  nodes.forEach((name, spec) => {
    if (spec.content?.includes("image")) {
      const content = spec.content.replace(/\s*\|\s*image|image\s*\|\s*/g, "");
      nodes = nodes.update(name, { ...spec, content });
    }
  });
  const doc = nodes.get("doc");
  if (!doc) throw new Error("markdown schema has no doc node");
  return nodes.update("doc", { ...doc, content: "(block | toplevel)+" });
}

export const schema = new Schema({
  nodes: withoutImages().append({ media, pending }),
  marks: markdownSchema.spec.marks.update("link", {
    ...markdownSchema.spec.marks.get("link"),
    // Following a link must not navigate away from the app.
    toDOM: (mark) => [
      "a",
      {
        href: mark.attrs["href"],
        title: mark.attrs["title"],
        target: "_blank",
        rel: "noopener noreferrer",
      },
    ],
  }),
});

function nodeType(name: string) {
  const t = schema.nodes[name];
  if (!t) throw new Error(`schema has no node type ${name}`);
  return t;
}

function markType(name: string) {
  const t = schema.marks[name];
  if (!t) throw new Error(`schema has no mark type ${name}`);
  return t;
}

/** Typed handles to the schema's node types (checked once at startup). */
export const N = {
  doc: nodeType("doc"),
  paragraph: nodeType("paragraph"),
  heading: nodeType("heading"),
  blockquote: nodeType("blockquote"),
  bullet_list: nodeType("bullet_list"),
  ordered_list: nodeType("ordered_list"),
  list_item: nodeType("list_item"),
  code_block: nodeType("code_block"),
  hard_break: nodeType("hard_break"),
  media: nodeType("media"),
  pending: nodeType("pending"),
};

export const M = {
  strong: markType("strong"),
  em: markType("em"),
  code: markType("code"),
};
