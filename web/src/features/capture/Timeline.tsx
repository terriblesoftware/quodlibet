// A time range editor: drag the start/end handles or split markers, click anywhere to seek.
// Renders a waveform when peaks are available, otherwise a plain track.
import { For, Show } from "solid-js";
import { formatDuration } from "../../ui/format";
import { Waveform } from "../../ui/Waveform";

type Target =
  | { kind: "start" }
  | { kind: "end" }
  | { kind: "mark"; index: number }
  | { kind: "seek" };

const GRAB_PX = 8;
/** For fingers. */
const GRAB_TOUCH_PX = 24;

export function Timeline(props: {
  durationMs: number;
  start: number;
  end: number;
  marks: readonly number[];
  time: number;
  peaks?: Uint8Array | undefined;
  onSeek: (ms: number) => void;
  onStart: (ms: number) => void;
  onEnd: (ms: number) => void;
  onMark: (index: number, ms: number) => void;
}) {
  let el!: HTMLDivElement;
  let target: Target | null = null;
  const frac = (ms: number) => (props.durationMs > 0 ? ms / props.durationMs : 0);

  const msAt = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * props.durationMs);
  };

  const pick = (e: PointerEvent): Target => {
    const r = el.getBoundingClientRect();
    const px = (ms: number) => r.left + frac(ms) * r.width;
    const targets: { at: number; target: Target }[] = [
      { at: props.start, target: { kind: "start" } },
      { at: props.end, target: { kind: "end" } },
      ...props.marks.map((at, index) => ({ at, target: { kind: "mark", index } as const })),
    ];
    // The closest one within reach.
    let best: Target = { kind: "seek" };
    let reach = e.pointerType === "touch" ? GRAB_TOUCH_PX : GRAB_PX;
    for (const { at, target } of targets) {
      const distance = Math.abs(px(at) - e.clientX);
      if (distance <= reach) {
        best = target;
        reach = distance;
      }
    }
    return best;
  };

  const apply = (t: Target, ms: number) => {
    switch (t.kind) {
      case "start":
        return props.onStart(Math.min(ms, props.end - 1));
      case "end":
        return props.onEnd(Math.max(ms, props.start + 1));
      case "mark":
        return props.onMark(t.index, Math.max(props.start + 1, Math.min(ms, props.end - 1)));
      case "seek":
        return props.onSeek(ms);
    }
  };

  return (
    <div class="timeline">
      <div
        ref={el}
        class="timeline-track"
        onPointerDown={(e) => {
          e.preventDefault();
          el.setPointerCapture(e.pointerId);
          target = pick(e);
          apply(target, msAt(e));
        }}
        onPointerMove={(e) => target && apply(target, msAt(e))}
        onPointerUp={() => {
          target = null;
        }}
        onPointerCancel={() => {
          target = null;
        }}
      >
        <Show when={props.peaks} fallback={<div class="plain-track" />}>
          {(p) => (
            <Waveform
              peaks={p()}
              height={72}
              playhead={frac(props.time)}
              keep={[frac(props.start), frac(props.end)]}
              marks={props.marks.map(frac)}
            />
          )}
        </Show>
        <Show when={!props.peaks}>
          <div class="dim" style={{ left: 0, width: `${frac(props.start) * 100}%` }} />
          <div class="dim" style={{ left: `${frac(props.end) * 100}%`, right: 0 }} />
          <For each={props.marks}>
            {(m) => <div class="mark" style={{ left: `${frac(m) * 100}%` }} />}
          </For>
          <div class="playhead" style={{ left: `${frac(props.time) * 100}%` }} />
        </Show>
        <div class="handle start" style={{ left: `${frac(props.start) * 100}%` }} />
        <div class="handle end" style={{ left: `${frac(props.end) * 100}%` }} />
      </div>
      <div class="timeline-labels mono muted">
        <span>{formatDuration(props.start)}</span>
        <span>
          {formatDuration(props.time)} · kept {formatDuration(props.end - props.start)}
        </span>
        <span>{formatDuration(props.end)}</span>
      </div>
    </div>
  );
}
