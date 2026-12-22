import {
  type BeforeLeaveEventArgs,
  useBeforeLeave,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "@solidjs/router";
import { useQueryClient } from "@tanstack/solid-query";
import { useActor } from "@xstate/solid";
import { createEffect, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { createActor, fromPromise, waitFor } from "xstate";
import { ApiError, errorMessage } from "../../api/client";
import {
  cachedIdea,
  deleteBlankIdea,
  isNewer,
  saveContent,
  settleContent,
  useCreateIdea,
  useDeleteIdea,
  useIdea,
  useSetTags,
  useVault,
} from "../../api/queries";
import { type Idea, type IdeaId, parseIdeaId, parseTagName, type TagName } from "../../api/types";
import { Editor, type EditorHandle } from "../../editor/Editor";
import type { HelixCommand } from "../../editor/helix/plugin";
import type { Command } from "../../keymap/bindings";
import { useKeyScope } from "../../keymap/scope";
import { autosaveMachine } from "../../machines/autosave";
import { ideaMachine } from "../../machines/idea";
import { ConfirmBar } from "../../ui/ConfirmBar";
import { HelixLine, type HelixLineHandle, type LineMode } from "../../ui/helixLine/HelixLine";
import { toast } from "../../ui/toast";
import { useTagCompletion } from "../tags";
import { useUndoDelete } from "../trash/undo";
import { setLastOpened, takeStart } from "./handoff";

export function IdeaRoute() {
  const params = useParams<{ id: string }>();
  return (
    <Show when={parseIdeaId(params.id)} keyed fallback={<NotFound />}>
      {(id) => <IdeaLoader id={id} />}
    </Show>
  );
}

/** Esc and q lead back to the ideas from pages that show no idea (missing, failed). */
function BackKeys() {
  const navigate = useNavigate();
  useKeyScope("idea", (command) => {
    if (command === "escape" || command === "back") navigate("/");
  });
  return null;
}

function NotFound() {
  return (
    <main class="page">
      <BackKeys />
      <p>This idea doesn't exist. It may have been deleted.</p>
      <a href="/">Back to all ideas</a>
    </main>
  );
}

function IdeaLoader(props: { id: IdeaId }) {
  const vault = useVault();
  const qc = useQueryClient();
  const [search] = useSearchParams<{ new?: string }>();
  // What is already here is shown at once, before even asking the server. Except an idea that
  // is empty here: it opens ready to write, which would conflict if it isn't empty anymore.
  const cached = cachedIdea(qc, vault, props.id);
  const ready = cached && (search.new === "1" || cached.blocks.length > 0) ? cached : null;
  const query = useIdea(() => props.id);
  // The editor owns the content once it is loaded, so nothing that happens to the query
  // afterwards (a refetch, an error) can touch it, apart from the check below.
  const [idea, setIdea] = createSignal<Idea | null>(ready);
  let page: IdeaDocumentHandle | undefined;
  setLastOpened(props.id);
  // Once, when the server has answered: the copy shown may have been outdated. It is only
  // replaced while nothing was done with it; after that, saving finds out (`conflicted`).
  let checked = false;
  createEffect(() => {
    if (checked || !query.isFetchedAfterMount || query.isFetching) return;
    checked = true;
    const shown = untrack(idea);
    if (shown && !page?.untouched()) return;
    if (query.isSuccess) {
      if (!shown || isNewer(query.data, shown)) setIdea(query.data);
    } else if (query.error instanceof ApiError && query.error.is("not_found")) {
      setIdea(null);
    }
  });
  const reload = async () => {
    const latest = await query.refetch();
    if (!latest.data) return void toast(`Couldn't load it: ${errorMessage(latest.error)}`);
    setIdea(null);
    setIdea(latest.data);
  };
  return (
    <Show
      when={idea()}
      keyed
      fallback={
        <Show when={query.isError} fallback={<main class="page" />}>
          {query.error instanceof ApiError && query.error.is("not_found") ? (
            <NotFound />
          ) : (
            <main class="page">
              <BackKeys />
              <p class="error">Couldn't load this idea: {errorMessage(query.error)}</p>
            </main>
          )}
        </Show>
      }
    >
      {(loaded) => (
        <IdeaDocument
          idea={loaded}
          onReload={reload}
          ref={(handle) => {
            page = handle;
          }}
        />
      )}
    </Show>
  );
}

type SaveStatus = "saved" | "saving" | "failed" | "rejected" | "conflicted";

type IdeaDocumentHandle = {
  /** Whether the idea was only looked at so far: replacing it now would interrupt nothing. */
  untouched: () => boolean;
};

function IdeaDocument(props: {
  idea: Idea;
  ref: (handle: IdeaDocumentHandle) => void;
  /** Replaces this document with the latest version from the server. */
  onReload: () => Promise<void>;
}) {
  const vault = useVault();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation<{ fromList?: boolean }>();
  const [search, setSearch] = useSearchParams<{ new?: string }>();
  const isNew = search.new === "1";
  const setTags = useSetTags(() => props.idea.id);
  const createIdea = useCreateIdea();
  const deleteIdea = useDeleteIdea();
  const { deleted } = useUndoDelete();
  // Nothing to look at in a new or empty idea: start writing right away.
  const startInInsert = isNew || props.idea.blocks.length === 0;
  const [page, sendPage, pageActor] = useActor(ideaMachine, {
    input: { startInInsert },
  });
  const [tags, setTagsLocal] = createSignal(props.idea.tags);
  // The tags line: its text, and whether that text parses as tags.
  const completeTag = useTagCompletion();
  const [tagDraft, setTagDraft] = createSignal(props.idea.tags.join(" "));
  const [tagError, setTagError] = createSignal<string | null>(null);
  const [tagsMode, setTagsMode] = createSignal<LineMode>("normal");
  let tagsLine: HelixLineHandle | undefined;
  const commitTags = (text: string) => {
    const next: TagName[] = [];
    const invalid: string[] = [];
    for (const word of text.split(/[\s,]+/).filter(Boolean)) {
      const t = parseTagName(word);
      if (!t) invalid.push(word);
      else if (!next.includes(t)) next.push(t);
    }
    if (invalid.length > 0) {
      setTagError(
        `${invalid.join(", ")} can't be a tag. Use letters, digits and - _ . / : only, and not has: or is: at the start.`,
      );
      return;
    }
    setTagError(null);
    if (next.join(" ") === tags().join(" ")) return;
    const previous = tags();
    setTagsLocal(next);
    setTags.mutate(next, {
      onError: () => {
        setTagsLocal(previous);
        setTagDraft(previous.join(" "));
      },
    });
  };
  let editor: EditorHandle | undefined;
  let baseRev = props.idea.rev;

  const autosave = createActor(
    autosaveMachine.provide({
      actors: {
        save: fromPromise(async () => {
          if (!editor) return;
          const conversion = editor.snapshot();
          const saved = await saveContent(vault, props.idea.id, baseRev, conversion.blocks);
          baseRev = saved.rev;
          editor.applySaved(conversion, saved);
          settleContent(qc, vault, saved);
        }),
      },
    }),
  ).start();
  onCleanup(() => autosave.stop());

  const [status, setStatus] = createSignal<SaveStatus>("saved");
  const [saveError, setSaveError] = createSignal<string | null>(null);
  autosave.subscribe((s) => {
    setSaveError(s.context.error);
    if (s.matches("conflicted")) setStatus("conflicted");
    else if (s.matches("failed")) setStatus("failed");
    else if (s.matches("rejected")) setStatus("rejected");
    else if (s.matches("saved")) setStatus("saved");
    else setStatus("saving");
  });

  if (isNew) setSearch({ new: undefined }, { replace: true });

  /** Back to where the idea was opened from: the same board, filter and scroll position. */
  const backToList = () => {
    if (location.state?.fromList) navigate(-1);
    else navigate("/");
  };

  /** Whether the idea never got any content (then leaving it deletes it). */
  const isBlank = () => editor?.isEmpty() === true && !editor.isBusy() && tags().length === 0;
  const isSaved = () => autosave.getSnapshot().matches("saved");
  props.ref({
    untouched: () =>
      autosave.getSnapshot().context.version === 0 &&
      page.matches("normal") &&
      !editor?.isBusy() &&
      tags() === props.idea.tags,
  });

  /** Saves this version as a new idea; the original stays as it is on the server. */
  const saveCopy = async () => {
    const blocks = editor?.snapshot().blocks.map((b) => b.content) ?? [];
    const copy = await createIdea.mutateAsync({ tags: tags(), blocks });
    toast("Your version was saved as a separate idea", {
      label: "Open",
      run: () => navigate(`/i/${copy.id}`),
    });
  };

  /** Waits until the last edit is saved, or can't be. */
  const flush = async () => {
    if (isSaved()) return;
    autosave.send({ type: "flush" });
    await waitFor(autosave, (s) =>
      ["saved", "failed", "rejected", "conflicted"].some((state) => s.value === state),
    );
  };

  /** Brings everything to safety before leaving. Returns what would still be lost, if any. */
  const settle = async (): Promise<string | null> => {
    if (editor?.isBusy()) return "A file isn't uploaded yet. Leave without it?";
    await flush();
    if (autosave.getSnapshot().matches("conflicted")) {
      if (isBlank()) return null; // Nothing of ours to keep.
      try {
        await saveCopy();
        return null;
      } catch (e) {
        return `Your latest changes couldn't be saved (${errorMessage(e)}). Leave without them?`;
      }
    }
    if (!isSaved()) {
      return `Your latest changes couldn't be saved (${saveError()}). Leave without them?`;
    }
    if (isBlank()) await deleteBlankIdea(qc, vault, props.idea.id, baseRev).catch(() => {});
    return null;
  };

  // Every way out of the page goes through here: Esc, links, `gs`, the browser's back button.
  const [warning, setWarning] = createSignal<{ message: string; go: () => void } | null>(null);
  /** Nothing is left to lose: navigation is free. */
  let cleared = false;
  // Only one leave runs at a time: pressing Esc again while it waits must not go back twice in
  // history (past the board, onto an older page).
  let leaving = false;
  const leaveWith = async (go: () => void) => {
    if (leaving) return;
    leaving = true;
    const leaveNow = () => {
      cleared = true;
      go();
    };
    const message = await settle();
    if (message === null) return leaveNow();
    leaving = false;
    setWarning({ message, go: leaveNow });
  };
  const leave = () => void leaveWith(backToList);
  useBeforeLeave((e: BeforeLeaveEventArgs) => {
    const samePage = typeof e.to === "string" && e.to.split(/[?#]/)[0] === e.from.pathname;
    if (cleared || samePage) return;
    if (isSaved() && !editor?.isBusy() && !isBlank()) return;
    e.preventDefault();
    void leaveWith(() => e.retry(true));
  });

  const deleteThis = async () => {
    const blank = isBlank();
    // The trash should hold the latest version.
    await flush();
    deleteIdea.mutate(props.idea.id, {
      onSuccess: () => {
        cleared = true;
        autosave.stop();
        if (!blank) deleted(props.idea.id);
        backToList();
      },
    });
  };

  const subs = [
    pageActor.on("deleteIdea", () => void deleteThis()),
    pageActor.on("enterInsert", (e) => editor?.enterInsert(e.at)),
    pageActor.on("enterInsertAt", (e) => editor?.enterInsertAt(e.pos)),
    pageActor.on("activate", () => editor?.activate()),
  ];
  onCleanup(() => {
    for (const s of subs) s.unsubscribe();
  });

  // Leaving insert mode switches the editor back to normal mode.
  createEffect(
    on(
      () => page.matches("insert"),
      (inserting) => {
        if (!inserting) editor?.setMode("normal");
      },
      { defer: true },
    ),
  );

  const extend = () => page.matches("select");
  /** Normal-mode commands go straight to the editor; edits end select mode, like Helix. */
  const helix = (command: HelixCommand, count: number, edits = false) => {
    if (!editor || !(page.matches("normal") || page.matches("select"))) return;
    const pos = editor.helix(command, count, extend());
    if (command === "change" && pos !== null) sendPage({ type: "changed", pos });
    else if (edits) sendPage({ type: "edited" });
  };
  const MOTIONS: Partial<Record<Command, HelixCommand>> = {
    "move.left": "left",
    "move.right": "right",
    "cursor.down": "down",
    "cursor.up": "up",
    "cursor.halfPageDown": "halfDown",
    "cursor.halfPageUp": "halfUp",
    "cursor.first": "docStart",
    "cursor.last": "docEnd",
    "word.next": "wordNext",
    "word.end": "wordEnd",
    "word.prev": "wordPrev",
    "WORD.next": "WORDNext",
    "WORD.end": "WORDEnd",
    "WORD.prev": "WORDPrev",
    "line.start": "lineStart",
    "line.end": "lineEnd",
    "select.line": "selectLine",
    "select.collapse": "collapse",
  };
  const EDITS: Partial<Record<Command, HelixCommand>> = {
    "edit.delete": "delete",
    "edit.change": "change",
    "edit.yank": "yank",
    "edit.pasteAfter": "pasteAfter",
    "edit.pasteBefore": "pasteBefore",
    "history.undo": "undo",
    "history.redo": "redo",
  };

  // The text's cursor is hidden while the cursor is up on the tags line.
  // (Read the mode before touching the editor: with `editor?.f(x)` an absent editor would
  // skip evaluating `x`, and the effect would never subscribe to the mode.)
  createEffect(() => {
    const onTags = page.matches("tags");
    editor?.showCursor(!onTags);
  });

  useKeyScope("idea", (command, count) => {
    // On the tags line its own key scope (ui/helixLine) is in charge.
    if (page.matches("tags")) return;
    // Only a single step up from the first line reaches the tags; gg and 5k stop at the text.
    if (command === "cursor.up" && count === 1 && page.matches("normal") && editor?.onFirstLine()) {
      return void sendPage({ type: "toTags" });
    }
    const motion = MOTIONS[command];
    if (motion) {
      helix(motion, count);
      // gg: show the whole top of the page (the tags too), like gg on the board.
      if (command === "cursor.first") window.scrollTo({ top: 0 });
      return;
    }
    const edit = EDITS[command];
    if (edit) return helix(edit, count, true);
    switch (command) {
      case "mode.select":
        sendPage({ type: "toggleSelect" });
        return;
      case "escape":
        // Esc steps out one level: insert/select → normal, normal → the list. (In insert mode
        // the editor handles Esc itself; it only gets here when the editor lost focus, and
        // must still work then, or there's no way out with the keyboard.)
        if (page.matches("select")) sendPage({ type: "escape" });
        else if (page.matches("insert")) sendPage({ type: "leaveInsert" });
        else if (page.matches("normal")) leave();
        return;
      case "activate":
        sendPage({ type: "activate" });
        return;
      case "insert.start":
        sendPage({ type: "insert", at: "start" });
        return;
      case "insert.end":
        sendPage({ type: "insert", at: "end" });
        return;
      case "insert.below":
        sendPage({ type: "insert", at: "below" });
        return;
      case "insert.above":
        sendPage({ type: "insert", at: "above" });
        return;
      case "back":
        leave();
        return;
      case "tags.edit":
        sendPage({ type: "editTags" });
        tagsLine?.enterInsert();
        return;
      case "record":
        editor?.record();
        return;
      case "idea.delete":
        sendPage({ type: "delete" });
        return;
    }
  });

  // Manual scrolling keeps the normal-mode cursor on screen, as in Helix.
  let clampFrame = 0;
  const onScroll = () => {
    if (clampFrame) return;
    clampFrame = requestAnimationFrame(() => {
      clampFrame = 0;
      if (page.matches("normal")) editor?.clampCursor(0, window.innerHeight);
    });
  };
  onMount(() => window.addEventListener("scroll", onScroll, { passive: true }));
  onCleanup(() => {
    window.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(clampFrame);
  });

  // Unsaved edits or uploads in progress: let the browser ask before closing the tab.
  const beforeUnload = (e: BeforeUnloadEvent) => {
    if (!isSaved() || editor?.isBusy()) e.preventDefault();
  };
  onMount(() => window.addEventListener("beforeunload", beforeUnload));
  onCleanup(() => window.removeEventListener("beforeunload", beforeUnload));

  const statusText = () => {
    switch (status()) {
      case "saved":
        return "Saved";
      case "saving":
        return "Saving";
      case "failed":
        return "Not saved yet, retrying";
      case "rejected":
        return "Not saved";
      case "conflicted":
        return "Changed elsewhere";
    }
  };

  return (
    <main class="page idea">
      <header class="idea-bar">
        <button type="button" class="link" onClick={() => leave()} title="Back to all ideas (q)">
          All ideas
        </button>
        <span
          class="mode keyboard-only"
          title="i, a, o: insert. v: select. Esc: back to normal. q: back to the list."
        >
          {page.matches("tags")
            ? tagsMode()
            : page.matches("insert")
              ? "insert"
              : page.matches("select")
                ? "select"
                : "normal"}
        </span>
        <button type="button" class="link touch-only" onClick={() => sendPage({ type: "delete" })}>
          Delete
        </button>
        <span
          class="save-status"
          classList={{ problem: status() !== "saved" && status() !== "saving" }}
          title={saveError() ?? ""}
        >
          {statusText()}
        </span>
      </header>

      <Show when={status() === "conflicted"}>
        <div class="notice">
          <p>
            This idea was changed in another tab or device, so your latest edits weren't saved to
            it. If you leave now, your version is kept as a separate idea.
          </p>
          <button
            type="button"
            onClick={() =>
              void saveCopy()
                .then(props.onReload)
                .catch(() => {})
            }
          >
            Keep both
          </button>{" "}
          <button type="button" class="danger" onClick={() => void props.onReload()}>
            Discard mine
          </button>
        </div>
      </Show>
      <Show when={status() === "rejected"}>
        <div class="notice">
          <p>Your latest edits can't be saved: {saveError()}.</p>
        </div>
      </Show>

      <Show when={warning()}>
        {(w) => (
          <ConfirmBar
            message={w().message}
            confirmLabel="Leave"
            onConfirm={() => {
              const { go } = w();
              setWarning(null);
              go();
            }}
            onCancel={() => setWarning(null)}
          />
        )}
      </Show>

      <Show when={page.matches("confirmingDelete")}>
        <ConfirmBar
          message="Move this idea to the trash?"
          onConfirm={() => sendPage({ type: "confirm" })}
          onCancel={() => sendPage({ type: "cancel" })}
        />
      </Show>

      {/* The tags are the line above the text: reach it with k from the first line. */}
      <div class="tag-row">
        <HelixLine
          value={tagDraft()}
          onInput={setTagDraft}
          onCommit={commitTags}
          active={page.matches("tags")}
          onActivate={() => sendPage({ type: "editTags" })}
          onDown={() => sendPage({ type: "fromTags" })}
          onEscape={() => leave()}
          onModeChange={setTagsMode}
          complete={completeTag}
          spaceBeforeAppend
          placeholder="Tags"
          label="Tags, separated by spaces"
          invalid={tagError() !== null}
          ref={(h) => {
            tagsLine = h;
          }}
        />
        <Show when={tagError()}>{(e) => <p class="error">{e()}</p>}</Show>
      </div>

      <Editor
        blocks={props.idea.blocks}
        onChange={() => autosave.send({ type: "change" })}
        onEscape={() => sendPage({ type: "leaveInsert" })}
        onTapText={(pos) => sendPage({ type: "insertAt", pos })}
        onClickEnd={() => sendPage({ type: "insertAt", pos: Number.MAX_SAFE_INTEGER })}
        ref={(h) => {
          editor = h;
          // The page may start in insert mode.
          if (page.matches("insert")) h.enterInsertAt(Number.MAX_SAFE_INTEGER);
          const start = isNew ? takeStart() : null;
          if (start === "recording") h.record();
          else if (start) h.insertFiles(start.files);
        }}
      />
    </main>
  );
}
