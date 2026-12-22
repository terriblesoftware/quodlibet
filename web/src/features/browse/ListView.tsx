import { A } from "@solidjs/router";
import { useQueryClient } from "@tanstack/solid-query";
import { createEffect, For, on, onCleanup, Show } from "solid-js";
import { prefetchIdea, useIdeaList, useVault } from "../../api/queries";
import type { BlockKind, IdeaSummary } from "../../api/types";
import { useKeyScope } from "../../keymap/scope";
import { formatRelative } from "../../ui/format";
import { useBrowseCursor, useIdeaPages } from "./cursor";
import type { ViewProps } from "./view";

const KIND_NAME: Record<Exclude<BlockKind, "text">, [string, string]> = {
  image: ["image", "images"],
  audio: ["audio clip", "audio clips"],
  video: ["video", "videos"],
  file: ["file", "files"],
};

/** "2 images, audio clip": what an idea holds besides text. */
function describeMedia(kinds: readonly BlockKind[]): string {
  const counts = new Map<Exclude<BlockKind, "text">, number>();
  for (const k of kinds) if (k !== "text") counts.set(k, (counts.get(k) ?? 0) + 1);
  return [...counts]
    .map(([k, n]) => (n === 1 ? KIND_NAME[k][0] : `${n} ${KIND_NAME[k][1]}`))
    .join(", ");
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The line shown for an idea: its opening text, else what media it holds. */
function headline(idea: IdeaSummary): string {
  return idea.excerpt ?? (capitalize(describeMedia(idea.kinds)) || "Empty idea");
}

/** How long the cursor or the mouse rests on an idea before it is fetched. */
const PREFETCH_DELAY_MS = 60;

export function ListView(props: ViewProps) {
  const vault = useVault();
  const qc = useQueryClient();
  const list = useIdeaList(props.query);
  const { items, loadMore, loadUntil, Frame } = useIdeaPages<IdeaSummary>(list, props);
  const { snapshot, send, moveBy, confirmBar, restoring, fromScroll, undo } = useBrowseCursor({
    items,
    loadMore,
    loadUntil,
    describe: headline,
    isBlank: (idea) => idea.kinds.length === 0,
    memoryKey: () => `list:${props.query()}`,
    indexAttribute: "data-idea-index",
    laidOut: () => items().length > 0,
  });

  // The list only has the first words of each idea: get the rest of the one likely to be opened.
  let timer: number | undefined;
  const expect = (idea: IdeaSummary | undefined) => {
    window.clearTimeout(timer);
    if (idea) timer = window.setTimeout(() => prefetchIdea(qc, vault, idea.id), PREFETCH_DELAY_MS);
  };
  onCleanup(() => window.clearTimeout(timer));
  createEffect(() => expect(items()[snapshot.context.selected]));

  useKeyScope("browse", (command, count) => {
    switch (command) {
      case "cursor.down":
      case "cursor.up":
      case "cursor.first":
      case "cursor.last":
      case "cursor.halfPageDown":
      case "cursor.halfPageUp":
        void moveBy(command, count);
        return;
      case "open":
        send({ type: "open" });
        return;
      case "idea.delete":
        send({ type: "delete" });
        return;
      case "history.undo":
        undo();
        return;
      default:
        props.onCommand(command);
    }
  });

  // Only when the selection moves (see BoardView): never in reaction to anything else.
  createEffect(
    on(
      () => snapshot.context.selected,
      (i) => {
        if (fromScroll() || restoring()) return;
        // The first row: show the whole page top (header, filter) too.
        if (i === 0) window.scrollTo({ top: 0 });
        else
          document.querySelector(`[data-idea-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
      },
    ),
  );

  return (
    <div class="list-view">
      {confirmBar()}
      <Frame>
        <ol class="idea-list" classList={{ stale: list.isPlaceholderData }}>
          <For each={items()}>
            {(idea, i) => (
              <li
                data-idea-index={i()}
                classList={{ selected: snapshot.context.selected === i() }}
                onMouseDown={() => send({ type: "select", index: i() })}
                onMouseEnter={() => expect(idea)}
              >
                <A href={`/i/${idea.id}`} state={{ fromList: true }} class="idea-row">
                  <span class="headline" classList={{ quiet: !idea.excerpt }}>
                    {headline(idea)}
                  </span>
                  <span class="row-meta">
                    <Show when={idea.excerpt && describeMedia(idea.kinds)}>
                      {(media) => <span>{media()}</span>}
                    </Show>
                    <For each={idea.tags}>{(t) => <span class="tag">{t}</span>}</For>
                    <time dateTime={idea.updated_at}>{formatRelative(idea.updated_at)}</time>
                  </span>
                </A>
              </li>
            )}
          </For>
        </ol>
      </Frame>
    </div>
  );
}
