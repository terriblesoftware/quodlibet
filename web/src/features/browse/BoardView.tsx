// The board: every idea rendered in full (nothing is cut off), packed into a masonry layout.
//
// Cards are measured by one shared ResizeObserver and positioned absolutely by `masonry()`
// (shortest column first, reading order otherwise). Measurement happens after layout and
// before paint, so cards never visibly jump into place. Keyboard movement is spatial
// (h/j/k/l) over the cards' actual positions.
import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { useFullIdeaList } from "../../api/queries";
import type { Idea, IdeaId } from "../../api/types";
import { useKeyScope } from "../../keymap/scope";
import { type Box, type Direction, move, sidewaysGoal } from "../../machines/spatial";
import { isControl } from "../../ui/controls";
import { formatRelative } from "../../ui/format";
import { useBrowseCursor, useIdeaPages } from "./cursor";
import { IdeaContent } from "./IdeaContent";
import { columnsFor, masonry } from "./masonry";
import type { ViewProps } from "./view";

const MIN_COLUMN_PX = 272;
const GAP_PX = 16;

/** Plain text of an idea's first text block, for the delete confirmation. */
function describe(idea: Idea): string {
  for (const b of idea.blocks) {
    if (b.content.kind === "text") return b.content.markdown.replace(/[#*_`>[\]()-]/g, "").trim();
  }
  return "this idea";
}

/**
 * How high each idea's card was when it was last on a board. Coming back to the board, the whole
 * layout is known from this before any card has been rendered. An idea that changed is a new
 * object, so its old height doesn't count.
 */
const remembered = new Map<IdeaId, { idea: Idea; width: number; height: number }>();

function rememberedHeight(idea: Idea, width: number): number | undefined {
  const r = remembered.get(idea.id);
  return r?.idea === idea && r.width === width ? r.height : undefined;
}

/** Card heights by idea, kept up to date by a single ResizeObserver. */
function createHeights() {
  const [heights, setHeights] = createSignal<ReadonlyMap<IdeaId, number>>(new Map());
  const onMeasured = new WeakMap<Element, (height: number) => void>();
  const observer = new ResizeObserver((entries) => {
    const next = new Map(heights());
    let changed = false;
    for (const entry of entries) {
      const id = (entry.target as HTMLElement).dataset["ideaId"] as IdeaId | undefined;
      const h = entry.borderBoxSize[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
      onMeasured.get(entry.target)?.(h);
      if (id && next.get(id) !== h) {
        next.set(id, h);
        changed = true;
      }
    }
    if (changed) setHeights(next);
  });
  onCleanup(() => observer.disconnect());
  return {
    heights,
    observe(el: HTMLElement, measured: (height: number) => void) {
      onMeasured.set(el, measured);
      observer.observe(el);
      onCleanup(() => observer.unobserve(el));
    },
  };
}

/** How far outside the screen cards are rendered right away. */
const MARGIN_PX = 1000;
/** How many of the other cards are rendered each time the browser has nothing else to do. */
const IDLE_CARDS = 15;

/**
 * Which cards to render first: those on screen, and then, in idle moments, all others. (Cards
 * whose height isn't known are always rendered: the layout waits for them.)
 */
function createRenderOrder(startY: number, total: () => number, query: () => string) {
  const [top, setTop] = createSignal(startY);
  // Scroll events come before the frame is painted, so a jump never shows empty cards.
  const onScroll = () => setTop(window.scrollY);
  window.addEventListener("scroll", onScroll, { passive: true });
  const [filled, setFilled] = createSignal(0);
  // Another filter shows other cards: start over.
  createComputed(on(query, () => setFilled(0), { defer: true }));
  const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 30));
  const cancel = window.cancelIdleCallback ?? window.clearTimeout;
  let handle = 0;
  createEffect(() => {
    if (filled() < total()) handle = idle(() => setFilled((n) => n + IDLE_CARDS));
  });
  onCleanup(() => {
    window.removeEventListener("scroll", onScroll);
    cancel(handle);
  });
  return (index: number, y: number, height: number) =>
    index < filled() ||
    (y < top() + window.innerHeight + MARGIN_PX && y + height > top() - MARGIN_PX);
}

export function BoardView(props: ViewProps) {
  const list = useFullIdeaList(props.query);
  const { items, loadMore, loadUntil, Frame } = useIdeaPages<Idea>(list, props);
  const { heights, observe } = createHeights();
  const [width, setWidth] = createSignal(0);
  const columns = createMemo(() => columnsFor(width(), MIN_COLUMN_PX, GAP_PX));
  const heightOf = (idea: Idea) =>
    heights().get(idea.id) ?? rememberedHeight(idea, columns().width);
  const cursor = useBrowseCursor({
    items,
    loadMore,
    loadUntil,
    describe,
    isBlank: (idea) => idea.blocks.length === 0,
    memoryKey: () => `board:${props.query()}`,
    indexAttribute: "data-card-index",
    laidOut: () => items().length > 0 && items().every((i) => heightOf(i) !== undefined),
  });
  const { snapshot, send, moveBy, confirmBar, restoring, fromScroll, undo } = cursor;
  const isDue = createRenderOrder(cursor.startY, () => items().length, props.query);
  let board: HTMLOListElement | undefined;

  const layout = createMemo(() => masonry(items().map(heightOf), columns(), GAP_PX));

  const measureBoard = (el: HTMLOListElement) => {
    board = el;
    const ro = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  };

  /** Card boxes in page coordinates, so they stay comparable while the page scrolls. */
  const boxes = (): Box[] =>
    [...(board?.querySelectorAll<HTMLElement>("[data-card-index]") ?? [])].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top + scrollY, bottom: r.bottom + scrollY };
    });

  // The height consecutive sideways moves aim for (like an editor's preferred column): kept
  // while only h/l move the cursor, so going back and forth returns to where it started.
  let sideways: { goalY: number; at: number } | null = null;

  const go = (dir: Direction, count: number) => {
    const all = boxes();
    const from = snapshot.context.selected;
    let goalY: number | undefined;
    if (dir === "left" || dir === "right") {
      goalY = sideways?.at === from ? sideways.goalY : sidewaysGoal(all, from);
    }
    const to = move(all, from, dir, count, goalY);
    sideways = goalY === undefined ? null : { goalY, at: to };
    send({ type: "select", index: to });
  };

  useKeyScope("board", (command, count) => {
    switch (command) {
      case "cursor.down":
        return go("down", count);
      case "cursor.up":
        return go("up", count);
      case "cursor.left":
        return go("left", count);
      case "cursor.right":
        return go("right", count);
      // As far as the columns go (moves clamp at the edges).
      case "line.start":
        return go("left", Number.MAX_SAFE_INTEGER);
      case "line.end":
        return go("right", Number.MAX_SAFE_INTEGER);
      case "cursor.first":
      case "cursor.last":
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

  // Bring the selection into view when it moves, and only then: cards keep changing height
  // while the page is scrolled (images, previews and waveforms load as they come into view),
  // and reacting to those layout changes would yank the page back to the selection.
  createEffect(
    on(
      () => snapshot.context.selected,
      (i) => {
        if (fromScroll() || restoring()) return;
        // Cards in the top row: show the whole page top (header, filter) too.
        if (layout().placements[i]?.y === 0) window.scrollTo({ top: 0 });
        else board?.querySelector(`[data-card-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
      },
    ),
  );

  return (
    <div class="board-view">
      {confirmBar()}
      <Frame>
        <ol
          class="board"
          classList={{ stale: list.isPlaceholderData }}
          ref={measureBoard}
          style={{ height: `${layout().height}px` }}
        >
          {/* Cards need the column width before they can be measured. */}
          <Show when={width() > 0}>
            <For each={items()}>
              {(idea, i) => (
                <Card
                  idea={idea}
                  index={i()}
                  width={columns().width}
                  position={layout().placements[i()]}
                  selected={snapshot.context.selected === i()}
                  observe={observe}
                  isDue={isDue}
                  onSelect={() => send({ type: "select", index: i() })}
                  onOpen={() => {
                    send({ type: "select", index: i() });
                    send({ type: "open" });
                  }}
                />
              )}
            </For>
          </Show>
        </ol>
      </Frame>
    </div>
  );
}

function Card(props: {
  idea: Idea;
  index: number;
  width: number;
  position: { x: number; y: number } | undefined;
  selected: boolean;
  observe: (el: HTMLElement, measured: (height: number) => void) => void;
  /** Whether a card of known size should be rendered by now. */
  isDue: (index: number, y: number, height: number) => boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  /** The height to keep free while the card isn't rendered yet; null once it is. */
  const reserved = createMemo<number | null>((before) => {
    if (before === null) return null;
    const height = rememberedHeight(props.idea, props.width);
    if (height === undefined) return null;
    return props.isDue(props.index, props.position?.y ?? 0, height) ? null : height;
  });
  const measured = (height: number) => {
    if (reserved() !== null) return;
    remembered.set(props.idea.id, { idea: props.idea, width: props.width, height });
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: cards are opened from the keyboard with Enter via the board key scope
    <li
      ref={(el) => props.observe(el, measured)}
      class="card"
      classList={{ selected: props.selected }}
      data-card-index={props.index}
      data-idea-id={props.idea.id}
      style={{
        width: `${props.width}px`,
        height: reserved() === null ? undefined : `${reserved()}px`,
        transform: `translate(${props.position?.x ?? 0}px, ${props.position?.y ?? 0}px)`,
      }}
      onMouseDown={(e) => {
        if (!isControl(e.target)) props.onSelect();
      }}
      onClick={(e) => {
        if (!isControl(e.target) && !window.getSelection()?.toString()) props.onOpen();
      }}
    >
      <Show when={reserved() === null}>
        <IdeaContent idea={props.idea} />
        <footer class="card-meta">
          <For each={props.idea.tags}>{(t) => <span class="tag">{t}</span>}</For>
          <time dateTime={props.idea.updated_at}>{formatRelative(props.idea.updated_at)}</time>
        </footer>
      </Show>
    </li>
  );
}
