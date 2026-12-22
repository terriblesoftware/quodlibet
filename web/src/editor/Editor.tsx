// The idea document editor: ProseMirror with media and upload placeholders as block atoms.
//
// Modes are decided by the idea page (machines/idea.ts) and applied here through the handle:
// - normal / select: Helix normal mode (editor/helix): the document is non-editable for the
//   browser; a block cursor and selection are drawn as decorations and moved by commands.
// - insert: an ordinary rich-text editor.
//
// Media is inserted where the cursor is: through the paperclip in the margin (which follows
// the cursor line), by pasting files, or by dropping them. Each file becomes a `pending` node
// tied to a capture; when the capture finishes, the placeholder is replaced by media nodes.
import { QueryClientProvider, useQueryClient } from "@tanstack/solid-query";
import type { Node } from "prosemirror-model";
import { EditorState, Selection, TextSelection, type Transaction } from "prosemirror-state";
import type { EditorView as EditorViewType, NodeView } from "prosemirror-view";
import { EditorView } from "prosemirror-view";
import { createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import { render } from "solid-js/web";
import { useVault, VaultContext } from "../api/queries";
import type { Block, BlockContent, Idea } from "../api/types";
import { CaptureEditorHost, CaptureStatus, createCaptures } from "../features/capture/captures";
import { Recorder } from "../features/capture/Recorder";
import { Media } from "../features/media/Media";
import type { InsertAt } from "../machines/idea";
import { isControl } from "../ui/controls";
import { usePageFiles } from "../ui/fileDrop";
import { blockIndexAt, blockPos, insertSelection } from "./blocks";
import { blocksToDoc, type Conversion, docToBlocks, isEmptyDoc, savedIds } from "./convert";
import {
  cursorFromInsert,
  type HelixCommand,
  helixPlugin,
  insertPos,
  onFirstLine,
  placeCursor,
  runHelix,
  selectionInfo,
  activate as setHelixActive,
} from "./helix/plugin";
import { insertTopLevel } from "./insert";
import { N, nextLocalKey } from "./schema";
import { editorPlugins } from "./setup";

/** Saved block ids are attached without counting as an edit. */
const IDS_META = "quodlibet/ids";

export type EditorMode = "normal" | "insert";

export type EditorHandle = {
  setMode: (mode: EditorMode) => void;
  /** Runs a normal-mode command; for `change`, returns where insert mode should start. */
  helix: (command: HelixCommand, count: number, extend: boolean) => number | null;
  /** Switches to insert mode before/after the selection, or on a new line below/above. */
  enterInsert: (at: InsertAt) => void;
  /** Switches to insert mode at a document position. */
  enterInsertAt: (pos: number) => void;
  /** Plays or pauses the media under the cursor, or downloads the file under it. */
  activate: () => void;
  /** Whether the normal-mode cursor is on the first line (the tags line is above it). */
  onFirstLine: () => boolean;
  /** Hides the normal-mode cursor (while the cursor is outside the text, on the tags). */
  showCursor: (visible: boolean) => void;
  /**
   * After manual scrolling: if the normal-mode cursor is outside the band `top..bottom`
   * (viewport coordinates), moves it to the first or last line that shows. Never scrolls.
   */
  clampCursor: (top: number, bottom: number) => void;
  /** The current content as blocks (pending uploads excluded). */
  snapshot: () => Conversion;
  /** Attaches ids from a save response to the content that was saved. */
  applySaved: (saved: Conversion, idea: Idea) => void;
  isEmpty: () => boolean;
  /** Whether files are still being captured or uploaded, or audio is being recorded. */
  isBusy: () => boolean;
  /** Captures files at the cursor (in normal mode: after the block holding it). */
  insertFiles: (files: readonly File[]) => void;
  /** Records audio, to insert at the cursor. */
  record: () => void;
};

export function Editor(props: {
  blocks: readonly Block[];
  onChange: () => void;
  /** Esc in insert mode. */
  onEscape: () => void;
  /** A click below the last element: start writing at the end. */
  onClickEnd: () => void;
  /** Text was tapped in normal mode. Without a keyboard, that has to mean writing there. */
  onTapText: (pos: number) => void;
  ref: (handle: EditorHandle) => void;
}) {
  const vault = useVault();
  const queryClient = useQueryClient();
  let host!: HTMLDivElement;
  let wrapper!: HTMLDivElement;
  let fileInput!: HTMLInputElement;
  let view: EditorViewType | undefined;
  let saved = savedIds(props.blocks);
  const [clipTop, setClipTop] = createSignal(0);
  const [empty, setEmpty] = createSignal(false);
  const [insertMode, setInsertMode] = createSignal(false);
  const [recording, setRecording] = createSignal(false);
  /** Whether the last press in the text was made with a finger. */
  let touched = false;

  /** Renders Solid UI inside a ProseMirror node view, with the app's contexts. */
  const mount = (el: HTMLElement, ui: () => JSX.Element) =>
    render(
      () => (
        <QueryClientProvider client={queryClient}>
          <VaultContext.Provider value={vault}>{ui()}</VaultContext.Provider>
        </QueryClientProvider>
      ),
      el,
    );

  const pendingPos = (key: number): number | null => {
    let found: number | null = null;
    view?.state.doc.descendants((node, pos) => {
      if (found !== null) return false;
      if (node.type === N.pending && node.attrs["key"] === key) found = pos;
      return found === null;
    });
    return found;
  };

  const captures = createCaptures(vault, {
    onCreated(key, contents: BlockContent[]) {
      const pos = view ? pendingPos(key) : null;
      if (!view || pos === null) return;
      const nodes = contents.map((content) =>
        N.media.create({ blockId: null, content, localKey: nextLocalKey() }),
      );
      view.dispatch(view.state.tr.replaceWith(pos, pos + 1, nodes).setMeta("addToHistory", false));
    },
    onDiscarded(key) {
      const pos = view ? pendingPos(key) : null;
      if (view && pos !== null)
        view.dispatch(view.state.tr.delete(pos, pos + 1).setMeta("addToHistory", false));
    },
  });

  const pendingKeys = (doc: Node) => {
    const keys = new Set<number>();
    doc.descendants((node) => {
      if (node.type === N.pending) keys.add(node.attrs["key"] as number);
      return node.isBlock;
    });
    return keys;
  };

  /** Removes placeholders whose capture is gone (undo brought them back). */
  const dropOrphans = () => {
    if (!view) return;
    const tr = view.state.tr;
    view.state.doc.forEach((node, pos) => {
      if (node.type !== N.pending || captures.byKey(node.attrs["key"] as number)) return;
      const at = tr.mapping.map(pos);
      tr.delete(at, at + node.nodeSize);
    });
    if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
  };

  /** Inserts placeholders for `files` at `at` (or the cursor) and starts capturing them. */
  const insertFiles = (files: readonly File[], at?: number) => {
    if (!view) return;
    let pos = at;
    if (pos === undefined && !insertMode()) {
      // Normal mode: after the block holding the cursor.
      const doc = view.state.doc;
      pos = blockPos(doc, blockIndexAt(doc, selectionInfo(view.state).to) + 1);
    }
    const keys = captures.add(files);
    if (keys.length === 0) return;
    const nodes = keys.map((key) => N.pending.create({ key }));
    const { state } = view;
    // At the cursor, typed-over text is replaced; elsewhere the selection is left alone.
    const tr = pos === undefined ? state.tr.deleteSelection() : state.tr;
    insertTopLevel(tr, pos ?? tr.selection.from, nodes);
    view.dispatch(tr.scrollIntoView());
  };

  // Inserting files is not limited to insert mode, unlike the browser's own editing (and with
  // it ProseMirror's paste and drop handlers).
  usePageFiles({
    onFiles: (files, at) => insertFiles(files, (at && view?.posAtCoords(at)?.pos) ?? undefined),
  });

  const updateClip = () => {
    if (!view) return;
    const top = wrapper.getBoundingClientRect().top;
    const cursor = insertMode() ? null : view.dom.querySelector(".hx-cursor, .hx-cursor-node");
    if (cursor) {
      setClipTop(cursor.getBoundingClientRect().top - top);
      return;
    }
    try {
      setClipTop(view.coordsAtPos(view.state.selection.from).top - top);
    } catch {
      // Positions inside atoms have no coordinates; keep the last spot.
    }
  };

  const setMode = (mode: EditorMode) => {
    if (!view) return;
    const wasInserting = insertMode();
    setInsertMode(mode === "insert");
    view.setProps({ editable: () => insertMode() });
    if (mode === "insert") {
      setHelixActive(view, false);
      return;
    }
    if (wasInserting) cursorFromInsert(view);
    setHelixActive(view, true);
    view.dom.blur();
  };

  const startInserting = (selection: Selection | null, tr?: Transaction) => {
    if (!view) return;
    setMode("insert");
    const t = tr ?? view.state.tr;
    if (selection) t.setSelection(selection.map(t.doc, t.mapping));
    view.dispatch(t.scrollIntoView());
    view.focus();
  };

  const revealCursor = () => {
    view?.dom.querySelector(".hx-cursor, .hx-cursor-node")?.scrollIntoView({ block: "nearest" });
  };

  onMount(() => {
    const state = EditorState.create({
      doc: blocksToDoc(props.blocks),
      plugins: [...editorPlugins({ onEscape: () => props.onEscape() }), helixPlugin],
    });
    view = new EditorView(host, {
      state,
      attributes: { class: "document", spellcheck: "true", "aria-label": "Idea" },
      editable: () => insertMode(),
      handleDOMEvents: {
        // (Not every browser says on the click itself what made it.)
        pointerdown(_view, event) {
          touched = event.pointerType === "touch";
          return false;
        },
        // Normal mode: a click puts the cursor on the clicked character (or media).
        click(v, event) {
          if (insertMode() || isControl(event.target)) return false;
          if (window.getSelection()?.isCollapsed === false) return false;
          const at = v.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!at) return false;
          const onMedia = at.inside >= 0 && v.state.doc.nodeAt(at.inside)?.type === N.media;
          if (touched && !onMedia) props.onTapText(at.pos);
          else placeCursor(v, onMedia ? at.inside : at.pos);
          return true;
        },
      },
      nodeViews: {
        media: (node) => new MediaView(node, mount),
        pending: (node) => new PendingView(node, mount, captures.byKey),
      },
      dispatchTransaction(tr: Transaction) {
        if (!view) return;
        const before = view.state.doc;
        view.updateState(view.state.apply(tr));
        if (tr.docChanged) {
          // Deleting a placeholder abandons its upload.
          const remaining = pendingKeys(view.state.doc);
          for (const key of pendingKeys(before)) if (!remaining.has(key)) captures.discard(key);
          if (!tr.getMeta(IDS_META)) props.onChange();
          dropOrphans();
        }
        setEmpty(isEmptyDoc(view.state.doc));
        if (!insertMode()) revealCursor();
        updateClip();
      },
      handlePaste(_view, event) {
        const files = [...(event.clipboardData?.files ?? [])];
        if (files.length === 0) return false;
        insertFiles(files);
        return true;
      },
      handleDrop(v, event) {
        const files = [...(event.dataTransfer?.files ?? [])];
        if (files.length === 0) return false;
        const at = v.posAtCoords({ left: event.clientX, top: event.clientY });
        insertFiles(files, at?.pos);
        event.preventDefault();
        return true;
      },
    });
    const ro = new ResizeObserver(updateClip);
    ro.observe(host);
    onCleanup(() => ro.disconnect());
    setEmpty(isEmptyDoc(view.state.doc));
    setHelixActive(view, true);
    placeCursor(view, 0);
    updateClip();

    props.ref({
      setMode,
      helix: (command, count, extend) => (view ? runHelix(view, command, count, extend) : null),
      enterInsert: (at) => {
        if (!view) return;
        if (at === "start" || at === "end") {
          startInserting(insertPos(view.state, at));
          return;
        }
        // A new line below/above the top-level block holding the cursor.
        const { from } = selectionInfo(view.state);
        const tr = insertSelection(view.state.tr, blockIndexAt(view.state.doc, from), at);
        startInserting(null, tr);
      },
      enterInsertAt: (pos) => {
        if (!view) return;
        const $pos = view.state.doc.resolve(Math.min(pos, view.state.doc.content.size));
        startInserting(TextSelection.findFrom($pos, 1, true) ?? Selection.near($pos));
      },
      activate: () => {
        if (!view) return;
        const { headAtom } = selectionInfo(view.state);
        if (headAtom === null) return;
        const el = view.nodeDOM(headAtom);
        if (!(el instanceof HTMLElement)) return;
        // Audio has its own play button (its player only exists once played).
        const play = el.querySelector<HTMLButtonElement>(".block-audio button.play");
        if (play) {
          play.click();
          return;
        }
        const media = el.querySelector<HTMLMediaElement>("video");
        if (media) {
          if (media.paused) void media.play();
          else media.pause();
          return;
        }
        // A text file opens in the viewer; anything else downloads.
        const file =
          el.querySelector<HTMLElement>("button.file-open") ??
          el.querySelector<HTMLAnchorElement>("a.file-download");
        file?.click();
      },
      onFirstLine: () => (view ? onFirstLine(view.state) : true),
      showCursor: (visible) => {
        if (view && !insertMode()) setHelixActive(view, visible);
      },
      clampCursor: (top, bottom) => {
        if (!view || insertMode()) return;
        const cursor = view.dom.querySelector(".hx-cursor, .hx-cursor-node");
        if (!cursor) return;
        const r = cursor.getBoundingClientRect();
        if (r.bottom > top && r.top < bottom) return;
        // A line just inside the edge the cursor went past, at the start of the text column.
        const box = view.dom.getBoundingClientRect();
        const y = r.top < top ? Math.max(top, box.top) + 12 : Math.min(bottom, box.bottom) - 12;
        const hit = view.posAtCoords({ left: box.left + 2, top: y });
        if (!hit) return;
        // On media, the cursor goes on the media itself.
        const node = hit.inside >= 0 ? view.state.doc.nodeAt(hit.inside) : null;
        placeCursor(view, node?.isAtom ? hit.inside : hit.pos);
      },
      snapshot: () => docToBlocks(view?.state.doc ?? blocksToDoc([]), saved),
      applySaved({ unsaved }, idea) {
        saved = savedIds(idea.blocks);
        if (!view || unsaved.length === 0) return;
        const ids = new Map(unsaved.map((u) => [u.localKey, idea.blocks[u.index]?.id]));
        const tr = view.state.tr.setMeta(IDS_META, true).setMeta("addToHistory", false);
        view.state.doc.descendants((node, pos) => {
          const id = node.type === N.media ? ids.get(node.attrs["localKey"] as string) : undefined;
          if (id) tr.setNodeMarkup(pos, undefined, { ...node.attrs, blockId: id });
          return node.isBlock && node.type !== N.media;
        });
        if (tr.docChanged) view.dispatch(tr);
      },
      isEmpty: () => (view ? isEmptyDoc(view.state.doc) : true),
      isBusy: () => recording() || (view ? pendingKeys(view.state.doc).size > 0 : false),
      insertFiles: (files) => insertFiles(files),
      record: () => setRecording(true),
    });
  });

  onCleanup(() => view?.destroy());

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a mouse convenience; the keyboard reaches the end with ge
    <div
      class="editor-wrap"
      classList={{ empty: empty(), normal: !insertMode() }}
      ref={wrapper}
      onMouseDown={(e) => {
        // Clicking anywhere below the last element starts writing on the (always present)
        // last line.
        if (!view || e.button !== 0) return;
        const last = view.dom.lastElementChild;
        if (last && e.clientY > last.getBoundingClientRect().bottom) {
          e.preventDefault();
          props.onClickEnd();
        }
      }}
    >
      <button
        type="button"
        class="clip"
        style={{ top: `${clipTop()}px` }}
        title="Insert a file here (images, audio and video can be edited first)"
        aria-label="Insert a file at the cursor"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => fileInput.click()}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M16.5 6.5 8.4 14.6a2 2 0 0 0 2.8 2.8l8.1-8.1a4 4 0 0 0-5.7-5.7L5.5 11.7a6 6 0 0 0 8.5 8.5l6.4-6.4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      </button>
      <button
        type="button"
        class="clip microphone"
        style={{ top: `${clipTop()}px` }}
        title="Record audio here (Space r)"
        aria-label="Record audio at the cursor"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setRecording(true)}
      >
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path
            d="M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5M6.5 11a5.5 5.5 0 0 0 11 0M12 16.5v4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
      </button>
      <div ref={host} />
      <Show when={recording()}>
        <Recorder
          onDone={(file) => {
            setRecording(false);
            if (file) insertFiles([file]);
            else if (insertMode()) view?.focus();
          }}
        />
      </Show>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          insertFiles(files);
          if (insertMode()) view?.focus();
        }}
      />
      <CaptureEditorHost
        captures={captures.captures}
        // Another capture may open its dialog next; only refocus once none is waiting.
        onClose={() =>
          queueMicrotask(() => document.querySelector(".modal") || (insertMode() && view?.focus()))
        }
      />
    </div>
  );
}

type Mount = (el: HTMLElement, ui: () => JSX.Element) => () => void;

class MediaView implements NodeView {
  dom: HTMLElement;
  private dispose: () => void;
  private content: BlockContent;

  constructor(node: Node, mount: Mount) {
    this.content = node.attrs["content"] as BlockContent;
    this.dom = document.createElement("div");
    this.dom.className = "media-node";
    this.dom.contentEditable = "false";
    const content = this.content;
    this.dispose = mount(this.dom, () => <Media content={content} />);
  }

  update(node: Node) {
    // Same media (only its id changed): keep the rendered element, e.g. a playing audio.
    return node.type === N.media && node.attrs["content"] === this.content;
  }

  selectNode() {
    this.dom.classList.add("selected");
  }

  deselectNode() {
    this.dom.classList.remove("selected");
  }

  stopEvent(e: Event) {
    return isControl(e.target) && !e.type.startsWith("drag");
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.dispose();
  }
}

class PendingView implements NodeView {
  dom: HTMLElement;
  private dispose: () => void;

  constructor(
    node: Node,
    mount: Mount,
    lookup: (key: number) => ReturnType<ReturnType<typeof createCaptures>["byKey"]>,
  ) {
    this.dom = document.createElement("div");
    this.dom.className = "pending-node";
    this.dom.contentEditable = "false";
    const capture = lookup(node.attrs["key"] as number);
    this.dispose = mount(this.dom, () => (
      <Show when={capture}>{(c) => <CaptureStatus capture={c()} />}</Show>
    ));
  }

  stopEvent(e: Event) {
    return isControl(e.target);
  }

  ignoreMutation() {
    return true;
  }

  destroy() {
    this.dispose();
  }
}
