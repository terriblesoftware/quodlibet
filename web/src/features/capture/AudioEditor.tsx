import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { formatDuration } from "../../ui/format";
import { EditorActions } from "./ImageEditor";
import { Timeline } from "./Timeline";
import { audioSegments, type Edit, type Probe } from "./types";
import { usePreviewPlayer } from "./usePreviewPlayer";

export function AudioEditor(props: {
  probe: Extract<Probe, { kind: "audio" }>;
  onSubmit: (edit: Edit | null) => void;
  onDiscard: () => void;
}) {
  const duration = props.probe.durationMs;
  const [start, setStart] = createSignal(0);
  const [end, setEnd] = createSignal(duration);
  const [splits, setSplits] = createSignal<number[]>([]);
  const player = usePreviewPlayer(() => ({ start: start(), end: end() }));
  const url = URL.createObjectURL(props.probe.file);
  onCleanup(() => URL.revokeObjectURL(url));

  const edit = createMemo(
    (): Extract<Edit, { kind: "audio" }> => ({
      kind: "audio",
      start: start(),
      end: end(),
      splits: splits(),
    }),
  );
  const segments = createMemo(() => audioSegments(edit()));

  const split = () => {
    const t = Math.round(player.time());
    if (t > start() && t < end() && !splits().includes(t))
      setSplits([...splits(), t].sort((a, b) => a - b));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const handled = (() => {
      switch (e.key) {
        case " ":
          player.toggle();
          return true;
        case "[":
          setStart(Math.min(Math.round(player.time()), end() - 1));
          return true;
        case "]":
          setEnd(Math.max(Math.round(player.time()), start() + 1));
          return true;
        case "s":
          split();
          return true;
        case "Backspace":
          setSplits(splits().slice(0, -1));
          return true;
        case "Enter":
          if (!e.ctrlKey && !e.metaKey) return false;
          props.onSubmit(edit());
          return true;
        default:
          return false;
      }
    })();
    if (handled) e.preventDefault();
  };

  return (
    <div
      class="editor"
      tabIndex={-1}
      ref={(el) => queueMicrotask(() => el.focus())}
      on:keydown={onKeyDown}
    >
      <audio ref={(el) => player.attach(el)} src={url} preload="auto" />
      <Timeline
        durationMs={duration}
        start={start()}
        end={end()}
        marks={splits()}
        time={player.time()}
        peaks={props.probe.peaks}
        onSeek={player.seek}
        onStart={setStart}
        onEnd={setEnd}
        onMark={(i, ms) =>
          setSplits(
            splits()
              .map((s, j) => (j === i ? ms : s))
              .sort((a, b) => a - b),
          )
        }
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
          <button type="button" onClick={split}>
            Split here <kbd>s</kbd>
          </button>
        </div>
        <Show when={segments().length > 1}>
          <ul class="segments">
            <For each={segments()}>
              {([a, b], i) => (
                <li class="mono">
                  {i() + 1}: {formatDuration(b - a)}
                  <Show when={i() > 0}>
                    <button
                      type="button"
                      class="subtle"
                      title="Remove this split"
                      onClick={() => setSplits(splits().filter((s) => s !== a))}
                    >
                      ×
                    </button>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
      <EditorActions
        addLabel={segments().length > 1 ? `Insert as ${segments().length} clips` : "Insert"}
        onAdd={() => props.onSubmit(edit())}
        onReset={() => {
          setStart(0);
          setEnd(duration);
          setSplits([]);
        }}
        onDiscard={props.onDiscard}
      />
    </div>
  );
}
