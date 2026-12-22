// Files being captured. Each file gets its own capture actor; the caller (the editor) decides
// where the result goes: `onCreated` receives the finished block contents, `onDiscarded` is
// told when a capture is abandoned. The oldest capture waiting for an edit is shown in a modal.
import { fromActorRef } from "@xstate/solid";
import { type Accessor, createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { type Actor, createActor, fromPromise } from "xstate";
import type { BlockContent, VaultId } from "../../api/types";
import { useKeyScope } from "../../keymap/scope";
import { formatBytes } from "../../ui/format";
import { AudioEditor } from "./AudioEditor";
import { ImageEditor } from "./ImageEditor";
import { captureMachine } from "./machine";
import type { Edit, Probe } from "./types";
import { VideoEditor } from "./VideoEditor";

export type CaptureActor = Actor<typeof captureMachine>;
export type Capture = { key: number; file: File; actor: CaptureActor };

let nextKey = 0;

/** The media pipeline pulls in Mediabunny; load it on first use. */
const pipeline = () => import("./pipeline");

export function createCaptures(
  vault: VaultId,
  handlers: {
    onCreated: (key: number, contents: BlockContent[]) => void;
    onDiscarded: (key: number) => void;
  },
) {
  const [captures, setCaptures] = createSignal<Capture[]>([]);
  const byKey = (key: number) => captures().find((c) => c.key === key);

  /** Stops a capture and frees its decoded image, if any. */
  const stop = ({ actor }: Capture) => {
    actor.stop();
    const { probe } = actor.getSnapshot().context;
    if (probe?.kind === "image") probe.bitmap.close();
  };

  const forget = (key: number) => {
    const capture = byKey(key);
    if (capture) stop(capture);
    setCaptures((cs) => cs.filter((c) => c.key !== key));
  };

  /** Starts capturing `files` (media or any other file); returns their keys. */
  const add = (files: readonly File[]): number[] => {
    const keys: number[] = [];
    for (const file of files) {
      const key = nextKey++;
      const machine = captureMachine.provide({
        actors: {
          probe: fromPromise(async ({ input }) => (await pipeline()).probe(input.file)),
          render: fromPromise(async ({ input, signal }) =>
            (await pipeline()).render(input.probe, input.edit, {
              signal,
              onProgress: (fraction) => input.sink.send({ type: "progress", fraction }),
            }),
          ),
          upload: fromPromise(async ({ input, signal }) =>
            (await pipeline()).upload(vault, input.pieces, {
              signal,
              onProgress: (fraction) => input.sink.send({ type: "progress", fraction }),
            }),
          ),
          create: fromPromise(async ({ input }) => {
            handlers.onCreated(key, input.contents);
          }),
        },
      });
      const actor = createActor(machine, { input: { file } });
      actor.subscribe((s) => {
        if (s.status !== "done") return;
        if (s.value === "discarded") handlers.onDiscarded(key);
        queueMicrotask(() => forget(key));
      });
      setCaptures((cs) => [...cs, { key, file, actor }]);
      actor.start();
      keys.push(key);
    }
    return keys;
  };

  /** Abandons a capture (e.g. its placeholder was deleted from the document). */
  const discard = (key: number) => byKey(key)?.actor.send({ type: "discard" });

  onCleanup(() => {
    for (const c of captures()) stop(c);
  });

  return { captures, byKey, add, discard };
}

type Snap = ReturnType<CaptureActor["getSnapshot"]>;

/** Status of one capture, shown where its media will appear. */
export function CaptureStatus(props: { capture: Capture }) {
  const snap = fromActorRef(props.capture.actor);
  const s = () => snap() as Snap;
  const label = () => {
    if (s().matches("probing")) return "Reading";
    if (s().matches("editing")) return "Waiting for you to finish editing";
    if (s().matches("rendering")) return "Processing";
    if (s().matches("uploading")) return "Uploading";
    return "";
  };
  const busy = () => s().matches("rendering") || s().matches("uploading");
  return (
    <div class="capture-status" classList={{ failed: s().matches("failed") }}>
      <span class="capture-name" title={props.capture.file.name}>
        {props.capture.file.name}
      </span>
      <span class="muted">{formatBytes(props.capture.file.size)}</span>
      <Switch fallback={<span class="muted">{label()}</span>}>
        <Match when={s().matches("failed")}>
          <span class="error">{s().context.error}</span>
          <button type="button" onClick={() => props.capture.actor.send({ type: "retry" })}>
            Retry
          </button>
        </Match>
      </Switch>
      <Show when={busy()}>
        <progress max={1} value={s().context.progress} />
      </Show>
      <button
        type="button"
        class="subtle"
        onClick={() => props.capture.actor.send({ type: "discard" })}
      >
        Remove
      </button>
    </div>
  );
}

/** The edit dialog for the oldest capture that is waiting for an edit. */
export function CaptureEditorHost(props: {
  captures: Accessor<Capture[]>;
  /** Called after the dialog is dismissed (to give focus back to where the user was). */
  onClose: () => void;
}) {
  const snaps = createMemo(() =>
    props.captures().map((c) => ({ capture: c, snap: fromActorRef(c.actor) })),
  );
  const editing = createMemo(() => snaps().find((x) => (x.snap() as Snap).matches("editing")));
  return (
    <Show when={editing()} keyed>
      {(x) => {
        const probe = (x.snap() as Snap).context.probe;
        return probe ? (
          <EditorModal
            probe={probe}
            name={x.capture.file.name}
            onSubmit={(edit) => {
              x.capture.actor.send({ type: "submit", edit });
              props.onClose();
            }}
            onDiscard={() => {
              x.capture.actor.send({ type: "discard" });
              props.onClose();
            }}
          />
        ) : null;
      }}
    </Show>
  );
}

function EditorModal(props: {
  probe: Probe;
  name: string;
  onSubmit: (e: Edit | null) => void;
  onDiscard: () => void;
}) {
  useKeyScope("modal", () => {});
  return (
    <div class="modal-backdrop">
      <div class="modal" role="dialog" aria-label={`Edit ${props.name}`}>
        <header class="modal-header">
          <span class="capture-name">{props.name}</span>
          <button type="button" class="subtle" onClick={() => props.onSubmit(null)}>
            Insert unedited
          </button>
        </header>
        <Switch>
          <Match when={props.probe.kind === "image" && props.probe}>
            {(p) => (
              <ImageEditor
                probe={p() as Extract<Probe, { kind: "image" }>}
                onSubmit={props.onSubmit}
                onDiscard={props.onDiscard}
              />
            )}
          </Match>
          <Match when={props.probe.kind === "audio" && props.probe}>
            {(p) => (
              <AudioEditor
                probe={p() as Extract<Probe, { kind: "audio" }>}
                onSubmit={props.onSubmit}
                onDiscard={props.onDiscard}
              />
            )}
          </Match>
          <Match when={props.probe.kind === "video" && props.probe}>
            {(p) => (
              <VideoEditor
                probe={p() as Extract<Probe, { kind: "video" }>}
                onSubmit={props.onSubmit}
                onDiscard={props.onDiscard}
              />
            )}
          </Match>
        </Switch>
      </div>
    </div>
  );
}
