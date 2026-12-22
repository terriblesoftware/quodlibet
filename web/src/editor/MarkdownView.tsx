// Read-only rendering of a text block, through the same parser and schema as the editor, so
// it looks exactly like the document and can never contain raw HTML.
import { DOMSerializer } from "prosemirror-model";
import { createEffect } from "solid-js";
import { markdownParser } from "./markdown";
import { schema } from "./schema";

const serializer = DOMSerializer.fromSchema(schema);

export function MarkdownView(props: { markdown: string }) {
  let el!: HTMLDivElement;
  createEffect(() => {
    const doc = markdownParser.parse(props.markdown);
    el.replaceChildren(serializer.serializeFragment(doc.content));
  });
  return <div class="document-view" ref={el} />;
}
