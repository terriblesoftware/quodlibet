import { createMemo, createSignal } from "solid-js";
import { IDENTITY_EDIT, type ImageEdit, outputSize, rotatedSize } from "../../media/geometry";
import { CropCanvas } from "./CropCanvas";
import { TransformControls } from "./TransformControls";
import type { Edit, Probe } from "./types";

export function ImageEditor(props: {
  probe: Extract<Probe, { kind: "image" }>;
  onSubmit: (edit: Edit | null) => void;
  onDiscard: () => void;
}) {
  const [edit, setEdit] = createSignal<ImageEdit>(IDENTITY_EDIT);
  const [aspect, setAspect] = createSignal<number | null>(null);
  const size = () => ({ w: props.probe.width, h: props.probe.height });
  const rotated = createMemo(() => rotatedSize(size(), edit().rotate));
  const patch = (p: Partial<ImageEdit>) => setEdit((e) => ({ ...e, ...p }));

  return (
    <div
      class="editor"
      tabIndex={-1}
      ref={(el) => queueMicrotask(() => el.focus())}
      on:keydown={(e) => {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          props.onSubmit({ kind: "image", edit: edit() });
        }
      }}
    >
      <CropCanvas
        source={props.probe.bitmap}
        size={size()}
        rotate={edit().rotate}
        flipH={edit().flipH}
        flipV={edit().flipV}
        crop={edit().crop}
        aspect={aspect()}
        onCrop={(crop) => patch({ crop })}
      />
      <TransformControls
        rotated={rotated()}
        rotate={edit().rotate}
        // The crop lives in the rotated frame, so it can't survive a rotation.
        onRotate={(rotate) => patch({ rotate, crop: null })}
        flipH={edit().flipH}
        onFlipH={(flipH) => patch({ flipH })}
        flipV={edit().flipV}
        onFlipV={(flipV) => patch({ flipV })}
        aspect={aspect()}
        onAspect={(a, crop) => {
          setAspect(a);
          patch({ crop });
        }}
        maxDim={edit().maxDim}
        onMaxDim={(maxDim) => patch({ maxDim })}
        output={outputSize(edit(), size())}
      />
      <EditorActions
        onAdd={() => props.onSubmit({ kind: "image", edit: edit() })}
        onReset={() => {
          setEdit(IDENTITY_EDIT);
          setAspect(null);
        }}
        onDiscard={props.onDiscard}
      />
    </div>
  );
}

export function EditorActions(props: {
  onAdd: () => void;
  onReset: () => void;
  onDiscard: () => void;
  addLabel?: string;
}) {
  return (
    <div class="editor-actions">
      <button type="button" class="danger subtle" onClick={() => props.onDiscard()}>
        Discard
      </button>
      <span class="spacer" />
      <button type="button" onClick={() => props.onReset()}>
        Reset
      </button>
      <button type="button" class="primary" onClick={() => props.onAdd()}>
        {props.addLabel ?? "Insert"} <kbd>Ctrl-Enter</kbd>
      </button>
    </div>
  );
}
