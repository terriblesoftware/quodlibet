import { createMemo, createSignal, onCleanup } from "solid-js";
import { outputSize, type Rect, type Rotation, rotatedSize } from "../../media/geometry";
import { CropCanvas } from "./CropCanvas";
import { EditorActions } from "./ImageEditor";
import { Timeline } from "./Timeline";
import { TransformControls } from "./TransformControls";
import type { Edit, Probe } from "./types";
import { usePreviewPlayer } from "./usePreviewPlayer";

export function VideoEditor(props: {
  probe: Extract<Probe, { kind: "video" }>;
  onSubmit: (edit: Edit | null) => void;
  onDiscard: () => void;
}) {
  const duration = props.probe.durationMs;
  const size = { w: props.probe.width, h: props.probe.height };
  const [start, setStart] = createSignal(0);
  const [end, setEnd] = createSignal(duration);
  const [rotate, setRotate] = createSignal<Rotation>(0);
  const [flip, setFlip] = createSignal(false);
  const [crop, setCrop] = createSignal<Rect | null>(null);
  const [aspect, setAspect] = createSignal<number | null>(null);
  const [maxDim, setMaxDim] = createSignal<number | null>(null);
  const [video, setVideo] = createSignal<HTMLVideoElement>();
  const player = usePreviewPlayer(() => ({ start: start(), end: end() }));
  const url = URL.createObjectURL(props.probe.file);
  onCleanup(() => URL.revokeObjectURL(url));

  const rotated = createMemo(() => rotatedSize(size, rotate()));
  const output = createMemo(() =>
    outputSize(
      { rotate: rotate(), flipH: flip(), flipV: false, crop: crop(), maxDim: maxDim() },
      size,
    ),
  );
  const edit = (): Edit => ({
    kind: "video",
    start: start(),
    end: end(),
    transform: { rotate: rotate(), flip: flip(), crop: crop(), maxDim: maxDim() },
  });

  const onKeyDown = (e: KeyboardEvent) => {
    let handled = true;
    if (e.key === " ") player.toggle();
    else if (e.key === "[") setStart(Math.min(Math.round(player.time()), end() - 1));
    else if (e.key === "]") setEnd(Math.max(Math.round(player.time()), start() + 1));
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) props.onSubmit(edit());
    else handled = false;
    if (handled) e.preventDefault();
  };

  return (
    <div
      class="editor"
      tabIndex={-1}
      ref={(el) => queueMicrotask(() => el.focus())}
      on:keydown={onKeyDown}
    >
      <video
        ref={(el) => {
          setVideo(el);
          player.attach(el);
        }}
        class="hidden-source"
        src={url}
        preload="auto"
        playsinline
      />
      {video() && (
        <CropCanvas
          source={video() as HTMLVideoElement}
          size={size}
          rotate={rotate()}
          flipH={flip()}
          flipV={false}
          crop={crop()}
          aspect={aspect()}
          onCrop={setCrop}
          frame={player.time()}
        />
      )}
      <Timeline
        durationMs={duration}
        start={start()}
        end={end()}
        marks={[]}
        time={player.time()}
        onSeek={player.seek}
        onStart={setStart}
        onEnd={setEnd}
        onMark={() => {}}
      />
      <div class="transform-controls">
        <div class="group">
          <button type="button" onClick={() => player.toggle()}>
            {player.playing() ? "Pause" : "Play"} <kbd>Space</kbd>
          </button>
          <button
            type="button"
            onClick={() => setStart(Math.min(Math.round(player.time()), end() - 1))}
          >
            Start here <kbd>[</kbd>
          </button>
          <button
            type="button"
            onClick={() => setEnd(Math.max(Math.round(player.time()), start() + 1))}
          >
            End here <kbd>]</kbd>
          </button>
        </div>
      </div>
      <TransformControls
        rotated={rotated()}
        rotate={rotate()}
        onRotate={(r) => {
          setRotate(r);
          setCrop(null);
        }}
        flipH={flip()}
        onFlipH={setFlip}
        aspect={aspect()}
        onAspect={(a, c) => {
          setAspect(a);
          setCrop(c);
        }}
        maxDim={maxDim()}
        onMaxDim={setMaxDim}
        output={output()}
      />
      <EditorActions
        onAdd={() => props.onSubmit(edit())}
        onReset={() => {
          setStart(0);
          setEnd(duration);
          setRotate(0);
          setFlip(false);
          setCrop(null);
          setAspect(null);
          setMaxDim(null);
        }}
        onDiscard={props.onDiscard}
      />
    </div>
  );
}
