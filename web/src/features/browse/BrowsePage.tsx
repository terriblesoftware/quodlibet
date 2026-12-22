import { useNavigate, useSearchParams } from "@solidjs/router";
import { createSignal, Show } from "solid-js";
import { useCreateIdea } from "../../api/queries";
import type { BlockContent, ErrorBody } from "../../api/types";
import type { Command } from "../../keymap/bindings";
import { usePageFiles } from "../../ui/fileDrop";
import { type Start, setStart } from "../idea/handoff";
import { BoardView } from "./BoardView";
import { ListView } from "./ListView";
import { TagQueryInput } from "./TagQueryInput";
import { loadViewMode, saveViewMode, type ViewMode } from "./view";

export function BrowsePage() {
  const [params, setParams] = useSearchParams<{ q?: string }>();
  const query = () => params.q ?? "";
  const createIdea = useCreateIdea();
  const navigate = useNavigate();
  const [mode, setMode] = createSignal<ViewMode>(loadViewMode());
  const [queryError, setQueryError] = createSignal<ErrorBody | null>(null);
  /** Whether the cursor is up in the filter box (which then owns the keyboard). */
  const [filtering, setFiltering] = createSignal(false);

  const switchTo = (m: ViewMode) => {
    setMode(m);
    saveViewMode(m);
  };
  /** Creates an idea and opens it, to write in or with something to put in it. */
  const newIdea = (start: Start | null = null, blocks: BlockContent[] = []) => {
    if (createIdea.isPending) return;
    createIdea.mutate(
      { blocks },
      {
        onSuccess: (idea) => {
          setStart(start);
          // fromList: leaving the new idea goes back in history, to this filter and position.
          navigate(`/i/${idea.id}?new=1`, { state: { fromList: true } });
        },
      },
    );
  };
  usePageFiles({
    onFiles: (files) => newIdea({ files }),
    onText: (markdown) => newIdea(null, [{ kind: "text", markdown }]),
  });

  const onCommand = (command: Command) => {
    switch (command) {
      case "search.focus":
        setFiltering(true);
        return;
      case "idea.new":
        newIdea();
        return;
      case "record":
        newIdea("recording");
        return;
      case "view.toggle":
        switchTo(mode() === "board" ? "list" : "board");
        return;
    }
  };

  const viewProps = { query, onQueryError: setQueryError, onCommand };

  return (
    <main class="browse" classList={{ wide: mode() === "board" }}>
      <header class="browse-header">
        <TagQueryInput
          value={query()}
          error={queryError()}
          onSubmit={(q) => setParams({ q: q || undefined }, { replace: true })}
          active={filtering()}
          onActivate={() => setFiltering(true)}
          onLeave={() => setFiltering(false)}
        />
        <fieldset class="view-switch">
          <legend class="visually-hidden">View</legend>
          <button
            type="button"
            aria-pressed={mode() === "board"}
            onClick={() => switchTo("board")}
            title="Board (v)"
          >
            Board
          </button>
          <button
            type="button"
            aria-pressed={mode() === "list"}
            onClick={() => switchTo("list")}
            title="List (v)"
          >
            List
          </button>
        </fieldset>
        <button
          type="button"
          onClick={() => newIdea()}
          disabled={createIdea.isPending}
          title="New idea (n)"
        >
          New idea
        </button>
      </header>
      <Show when={mode() === "board"} fallback={<ListView {...viewProps} />}>
        <BoardView {...viewProps} />
      </Show>
    </main>
  );
}
