import { For, Show } from "solid-js";
import type { Idea } from "../../api/types";
import { MarkdownView } from "../../editor/MarkdownView";
import { Media } from "../media/Media";

/** A whole idea, read-only (on the board and in the trash). */
export function IdeaContent(props: { idea: Idea }) {
  return (
    <div class="card-body">
      <Show when={props.idea.blocks.length > 0} fallback={<p class="muted">Empty idea</p>}>
        <For each={props.idea.blocks}>
          {(block) =>
            block.content.kind === "text" ? (
              <MarkdownView markdown={block.content.markdown} />
            ) : (
              <div class="card-media">
                <Media content={block.content} compact />
              </div>
            )
          }
        </For>
      </Show>
    </div>
  );
}
