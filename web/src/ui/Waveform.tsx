// Draws waveform peaks (see media/peaks.ts) with an optional playhead, kept range and markers.
// Purely presentational: pointer handling belongs to the caller.
import { createEffect, onCleanup, onMount } from "solid-js";

export function Waveform(props: {
  peaks: Uint8Array;
  /** 0..1 */
  playhead?: number | undefined;
  /** Highlighted (kept) range as fractions; outside is dimmed. */
  keep?: readonly [number, number] | undefined;
  /** Marker positions as fractions (e.g. split points). */
  marks?: readonly number[] | undefined;
  height?: number;
  ref?: (el: HTMLCanvasElement) => void;
  onPointerDown?: (e: PointerEvent) => void;
}) {
  let canvas!: HTMLCanvasElement;
  let width = 0;

  const draw = () => {
    const ctx = canvas.getContext("2d");
    if (!ctx || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = props.height ?? 56;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);

    const css = getComputedStyle(canvas);
    const fg = css.getPropertyValue("--wave").trim() || "#888";
    const dim = css.getPropertyValue("--wave-dim").trim() || "#8884";
    const accent = css.getPropertyValue("--accent").trim() || "#f80";

    const peaks = props.peaks;
    const n = peaks.length;
    const keep = props.keep ?? [0, 1];
    const bars = Math.max(1, Math.floor(width / 2));
    for (let i = 0; i < bars; i++) {
      const from = Math.floor((i / bars) * n);
      const to = Math.max(from + 1, Math.floor(((i + 1) / bars) * n));
      let v = 0;
      for (let j = from; j < to && j < n; j++) v = Math.max(v, peaks[j] ?? 0);
      const amp = Math.max(1, (v / 255) * (h - 4));
      const frac = i / bars;
      const played = props.playhead !== undefined && frac < props.playhead;
      ctx.fillStyle = frac < keep[0] || frac > keep[1] ? dim : played ? accent : fg;
      ctx.fillRect(i * 2, (h - amp) / 2, 1.5, amp);
    }

    ctx.fillStyle = accent;
    for (const m of props.marks ?? []) ctx.fillRect(Math.round(m * width) - 1, 0, 2, h);
    if (props.playhead !== undefined) ctx.fillRect(Math.round(props.playhead * width), 0, 1, h);
  };

  onMount(() => {
    const ro = new ResizeObserver(([entry]) => {
      width = entry?.contentRect.width ?? 0;
      draw();
    });
    ro.observe(canvas);
    onCleanup(() => ro.disconnect());
  });

  createEffect(() => {
    // Track every prop that affects the drawing.
    void [
      props.peaks,
      props.playhead,
      props.keep?.[0],
      props.keep?.[1],
      props.marks?.join(),
      props.height,
    ];
    draw();
  });

  return (
    <canvas
      ref={(el) => {
        canvas = el;
        props.ref?.(el);
      }}
      class="waveform"
      style={{ height: `${props.height ?? 56}px` }}
      onPointerDown={(e) => props.onPointerDown?.(e)}
    />
  );
}
