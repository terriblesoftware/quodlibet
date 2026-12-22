// Drives an <audio>/<video> element for range previews: plays only within [start, end],
// and exposes a smooth playhead (requestAnimationFrame while playing).
import { createSignal, onCleanup } from "solid-js";

export function usePreviewPlayer(range: () => { start: number; end: number }) {
  const [time, setTime] = createSignal(range().start);
  const [playing, setPlaying] = createSignal(false);
  let el: HTMLMediaElement | undefined;
  let raf = 0;

  const tick = () => {
    if (!el) return;
    const ms = el.currentTime * 1000;
    if (ms >= range().end) {
      el.pause();
      el.currentTime = range().start / 1000;
      setTime(range().start);
      return;
    }
    setTime(ms);
    raf = requestAnimationFrame(tick);
  };

  onCleanup(() => {
    cancelAnimationFrame(raf);
    el?.pause();
  });

  return {
    time,
    playing,
    attach(media: HTMLMediaElement) {
      el = media;
      media.addEventListener("play", () => {
        setPlaying(true);
        raf = requestAnimationFrame(tick);
      });
      media.addEventListener("pause", () => {
        setPlaying(false);
        cancelAnimationFrame(raf);
      });
      media.addEventListener("seeked", () => setTime(media.currentTime * 1000));
    },
    seek(ms: number) {
      if (el) el.currentTime = ms / 1000;
      setTime(ms);
    },
    toggle() {
      if (!el) return;
      if (!el.paused) {
        el.pause();
        return;
      }
      const { start, end } = range();
      const t = el.currentTime * 1000;
      if (t < start || t >= end) el.currentTime = start / 1000;
      void el.play();
    },
  };
}
