// Deleted ideas, until they are purged (30 days after deletion, by the server).
import { useNavigate } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch } from "solid-js";
import { errorMessage } from "../../api/client";
import { useEmptyTrash, useRestoreIdea, useTrash } from "../../api/queries";
import { useKeyScope } from "../../keymap/scope";
import { clampIndex, moveCursor } from "../../machines/list-cursor";
import { ConfirmBar } from "../../ui/ConfirmBar";
import { formatRelative } from "../../ui/format";
import { IdeaContent } from "../browse/IdeaContent";

export function TrashPage() {
  const trash = useTrash();
  const restore = useRestoreIdea();
  const empty = useEmptyTrash();
  const navigate = useNavigate();
  const items = createMemo(() => trash.data ?? []);
  const [cursor, setCursor] = createSignal(0);
  const selected = () => clampIndex(cursor(), items().length);
  const [confirming, setConfirming] = createSignal(false);

  const restoreAt = (i: number) => {
    const item = items()[i];
    if (item && !restore.isPending) restore.mutate(item.idea.id);
  };

  useKeyScope("trash", (command, count) => {
    switch (command) {
      case "cursor.down":
      case "cursor.up":
      case "cursor.first":
      case "cursor.last":
        setCursor(moveCursor(selected(), items().length, command, count, 1));
        return;
      case "trash.restore":
        restoreAt(selected());
        return;
      case "trash.empty":
        if (items().length > 0) setConfirming(true);
        return;
      case "back":
        navigate("/");
        return;
    }
  });

  createEffect(
    on(
      selected,
      (i) =>
        document.querySelector(`[data-trash-index="${i}"]`)?.scrollIntoView({ block: "nearest" }),
      { defer: true },
    ),
  );

  return (
    <main class="page trash">
      <header class="idea-bar">
        <button type="button" class="link" onClick={() => navigate("/")} title="Back (q)">
          All ideas
        </button>
        <Show when={items().length > 0}>
          <button type="button" class="link" onClick={() => setConfirming(true)} title="(D)">
            Empty the trash
          </button>
        </Show>
      </header>
      <h1>Trash</h1>
      <p class="muted">Deleted ideas are kept here for 30 days.</p>
      <Show when={confirming()}>
        <ConfirmBar
          message={`Delete ${items().length === 1 ? "this idea" : `these ${items().length} ideas`} for good?`}
          onConfirm={() => {
            setConfirming(false);
            empty.mutate();
          }}
          onCancel={() => setConfirming(false)}
        />
      </Show>
      <Switch>
        <Match when={trash.isPending}>
          <p class="muted">Loading</p>
        </Match>
        <Match when={trash.isError && !trash.data}>
          <p class="error">Couldn't load the trash: {errorMessage(trash.error)}</p>
        </Match>
        <Match when={items().length === 0}>
          <p class="muted empty">The trash is empty.</p>
        </Match>
        <Match when={true}>
          <ol class="trash-list">
            <For each={items()}>
              {(item, i) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: selection has its own keys (j, k)
                <li
                  class="card"
                  classList={{ selected: selected() === i() }}
                  data-trash-index={i()}
                  onClick={() => setCursor(i())}
                >
                  <IdeaContent idea={item.idea} />
                  <footer class="card-meta">
                    <For each={item.idea.tags}>{(t) => <span class="tag">{t}</span>}</For>
                    <time dateTime={item.deleted_at}>
                      deleted {formatRelative(item.deleted_at)}
                    </time>
                    <button type="button" onClick={() => restoreAt(i())}>
                      Restore
                    </button>
                  </footer>
                </li>
              )}
            </For>
          </ol>
        </Match>
      </Switch>
    </main>
  );
}
