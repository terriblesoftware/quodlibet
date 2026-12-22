// What the board and the list share: the cursor machine wired to navigation, deletion and
// loading more, and the delete confirmation.
import { useBeforeLeave, useNavigate } from "@solidjs/router";
import { useActor } from "@xstate/solid";
import {
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
} from "solid-js";
import { ApiError, errorMessage } from "../../api/client";
import { useDeleteIdea } from "../../api/queries";
import type { ErrorBody, IdeaId } from "../../api/types";
import { browseMachine, PAGE } from "../../machines/browse";
import { type CursorCommand, moveCursor } from "../../machines/list-cursor";
import { type Box, clampToView } from "../../machines/spatial";
import { ConfirmBar } from "../../ui/ConfirmBar";
import { toast } from "../../ui/toast";
import { lastOpened } from "../idea/handoff";
import { useUndoDelete } from "../trash/undo";
import type { ViewProps } from "./view";

/** The parts of an infinite query that both views use. */
type Pages<T> = {
  data: { pages: { items: T[] }[] } | undefined;
  error: Error | null;
  isPending: boolean;
  isError: boolean;
  hasNextPage: boolean;
  isFetching: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  isPlaceholderData: boolean;
  fetchNextPage: (opts?: { cancelRefetch?: boolean }) => Promise<{ isError: boolean }>;
};

/** The ideas loaded so far, loading more of them, and reporting an invalid query. */
export function useIdeaPages<T>(list: Pages<T>, view: ViewProps) {
  const items = createMemo((): T[] => list.data?.pages.flatMap((p) => p.items) ?? []);
  const loadMore = () => {
    if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
  };
  // All ideas are loaded right away, so that every place in the list can be reached without
  // waiting. (After an error, coming near the end tries again.)
  createEffect(() => {
    if (!list.isFetching && !list.isFetchNextPageError && !list.isPlaceholderData) loadMore();
  });
  let latest = 0;
  onCleanup(() => {
    latest++;
  });
  /**
   * Loads pages until there are `count` ideas, or no more. Resolves to false if that became
   * pointless: a later call replaced this one, the filter changed, or the view is gone.
   */
  const loadUntil = async (count: number): Promise<boolean> => {
    const call = ++latest;
    const query = view.query();
    while (items().length < count && list.hasNextPage) {
      // Joins a fetch that is already under way, instead of starting it over.
      const { isError } = await list.fetchNextPage({ cancelRefetch: false });
      if (call !== latest || query !== view.query()) return false;
      if (isError) {
        toast("Couldn't load all ideas");
        break;
      }
    }
    return true;
  };
  const queryError = (): ErrorBody | null => {
    const e = list.error;
    return e instanceof ApiError && e.is("invalid_query") ? e.body : null;
  };
  createEffect(() => view.onQueryError(queryError()));

  /** Shows the ideas, or why there are none; loads more when the end comes near. */
  const Frame = (props: { children: JSX.Element }) => (
    <Switch>
      <Match when={list.isPending}>
        <p class="muted loading">Loading</p>
      </Match>
      {/* Ideas that are already here stay, even if refreshing them failed. */}
      <Match when={list.isError && !list.data && !queryError()}>
        <p class="error">Couldn't load ideas: {errorMessage(list.error)}</p>
      </Match>
      <Match when={items().length === 0 && !queryError()}>
        <p class="muted empty">
          {view.query()
            ? "No ideas match this filter."
            : "Nothing here yet. Press n to write your first idea, or drop a file."}
        </p>
      </Match>
      <Match when={true}>
        {props.children}
        <Sentinel loaded={items().length} onVisible={loadMore} />
      </Match>
    </Switch>
  );
  return { items, loadMore, loadUntil, Frame };
}

/** Where each view (and filter) was scrolled to when it was left. */
const scrollMemory = new Map<string, number>();

export function useBrowseCursor<T extends { id: IdeaId }>(opts: {
  items: () => readonly T[];
  loadMore: () => void;
  loadUntil: (count: number) => Promise<boolean>;
  /** A short description of an idea, for the delete confirmation. */
  describe: (item: T) => string;
  /** Whether an idea has no content (deleting it can't be undone). */
  isBlank: (item: T) => boolean;
  /** Identifies the view and filter, for restoring the scroll position on return. */
  memoryKey: () => string;
  /** Whether the items are laid out (measured), so a remembered scroll position is valid. */
  laidOut: () => boolean;
  /** The data attribute holding each item's index on its element ("data-card-index"). */
  indexAttribute: string;
}) {
  const navigate = useNavigate();
  // Coming back from an idea: restore the scroll position once the layout is ready, and keep
  // the "scroll the selection into view" behaviour out of the way until then.
  const saved = scrollMemory.get(opts.memoryKey());
  const [restoring, setRestoring] = createSignal(saved !== undefined);
  createEffect(() => {
    if (!restoring() || !opts.laidOut()) return;
    window.scrollTo({ top: saved ?? 0 });
    setRestoring(false);
  });
  useBeforeLeave(() => {
    scrollMemory.set(opts.memoryKey(), window.scrollY);
  });
  const deleteIdea = useDeleteIdea();
  const { deleted, undo } = useUndoDelete();
  const [snapshot, send, actor] = useActor(browseMachine);

  let restored = false;
  createEffect(
    on(opts.items, (xs) => {
      send({ type: "items", ids: xs.map((i) => i.id) });
      // Coming back from an idea (or switching views): put the cursor back on it.
      if (!restored && xs.length > 0) {
        restored = true;
        const i = xs.findIndex((x) => x.id === lastOpened());
        if (i >= 0) send({ type: "select", index: i });
      }
    }),
  );

  const subs = [
    actor.on("open", (e) => navigate(`/i/${e.id}`, { state: { fromList: true } })),
    actor.on("delete", ({ id }) => {
      const item = opts.items().find((i) => i.id === id);
      const blank = item !== undefined && opts.isBlank(item);
      deleteIdea.mutate(id, { onSuccess: () => blank || deleted(id) });
    }),
    actor.on("nearEnd", () => opts.loadMore()),
  ];
  onCleanup(() => {
    for (const s of subs) s.unsubscribe();
  });

  // Moves by position (`ge`, `80gg`) can lead past the ideas loaded so far. Then they wait for
  // the rest to be loaded and laid out: before that, there is no place to scroll to.
  type Jump = { command: CursorCommand; count: number; from: number };
  const [jump, setJump] = createSignal<Jump | null>(null);
  const moveBy = async (command: CursorCommand, count: number) => {
    setJump(null);
    const from = snapshot.context.selected;
    const target = moveCursor(from, Number.POSITIVE_INFINITY, command, count, PAGE);
    if (await opts.loadUntil(target + 1)) setJump({ command, count, from });
  };
  createEffect(() => {
    const j = jump();
    if (!j || !opts.laidOut()) return;
    setJump(null);
    // Unless the cursor was moved in the meantime.
    if (snapshot.context.selected === j.from) send({ type: "cursor", ...j });
  });

  const confirmBar = (): JSX.Element => (
    <Show when={snapshot.matches("confirmingDelete")}>
      <ConfirmBar
        message={(() => {
          const item = opts.items().find((i) => i.id === snapshot.context.pendingDelete);
          const text = item ? opts.describe(item) : "this idea";
          return `Delete “${text.length > 48 ? `${text.slice(0, 47)}…` : text}”?`;
        })()}
        onConfirm={() => send({ type: "confirm" })}
        onCancel={() => send({ type: "cancel" })}
      />
    </Show>
  );

  // Manual scrolling keeps the selection on screen (as Helix does): once the selected item has
  // left the view, the nearest item still in view is selected, without scrolling the page.
  let clamped = false;
  let frame = 0;
  const clamp = () => {
    frame = 0;
    if (restoring() || !snapshot.matches("idle")) return;
    const boxes: Box[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(`[${opts.indexAttribute}]`)) {
      const i = Number(el.getAttribute(opts.indexAttribute));
      const r = el.getBoundingClientRect();
      boxes[i] = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    }
    // The sticky header covers the top of the page.
    const top = document.querySelector(".browse-header")?.getBoundingClientRect().bottom ?? 0;
    const selected = snapshot.context.selected;
    const next = clampToView(boxes, selected, Math.max(0, top), window.innerHeight);
    if (next !== selected) {
      clamped = true;
      send({ type: "select", index: next });
    }
  };
  const onScroll = () => {
    if (!frame) frame = requestAnimationFrame(clamp);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onCleanup(() => {
    window.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(frame);
  });
  /** Whether the latest selection change came from scrolling (and so must not scroll). */
  const fromScroll = () => {
    const c = clamped;
    clamped = false;
    return c;
  };

  /** Where the page is going to be scrolled to at first. */
  const startY = saved ?? 0;
  return { snapshot, send, moveBy, confirmBar, restoring, startY, fromScroll, undo };
}

/** Loads more while the end of the ideas is near the viewport. */
function Sentinel(props: { loaded: number; onVisible: () => void }) {
  let el!: HTMLDivElement;
  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) props.onVisible();
    },
    { rootMargin: "800px" },
  );
  // Observing anew reports the current state: an observer only fires on changes, and on a tall
  // window the end can still be in view after a page was added.
  createEffect(
    on(
      () => props.loaded,
      () => {
        observer.disconnect();
        observer.observe(el);
      },
    ),
  );
  onCleanup(() => observer.disconnect());
  return <div ref={el} />;
}
