// Records audio with the microphone. The recording then goes through the same capture flow as
// any other audio file (trim, split, insert).
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { errorMessage } from "../../api/client";
import { useKeyScope } from "../../keymap/scope";
import { formatDuration } from "../../ui/format";
import { toast } from "../../ui/toast";

function fileName(mime: string): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = new Date();
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const extension = mime.split("/")[1] ?? "webm";
  return `Recording ${day} ${pad(d.getHours())}.${pad(d.getMinutes())}.${extension}`;
}

export function Recorder(props: {
  /** Called once: with the recording, or null when there is none. */
  onDone: (file: File | null) => void;
}) {
  const [elapsed, setElapsed] = createSignal<number | null>(null);
  const [finishing, setFinishing] = createSignal(false);
  /** 0..1, so you can see that the microphone picks something up. */
  const [level, setLevel] = createSignal(0);
  let stream: MediaStream | undefined;
  let recorder: MediaRecorder | undefined;
  let context: AudioContext | undefined;
  let frame = 0;
  let disposed = false;
  const chunks: Blob[] = [];

  const release = () => {
    cancelAnimationFrame(frame);
    for (const t of stream?.getTracks() ?? []) t.stop();
    void context?.close();
    context = undefined;
  };

  const start = async () => {
    if (!navigator.mediaDevices) throw new Error("the browser only allows it over HTTPS");
    // The voice-call clean-up filters ruin music and room sound.
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    stream = await navigator.mediaDevices.getUserMedia({ audio });
    if (disposed) return release();
    recorder = new MediaRecorder(stream);
    recorder.addEventListener("dataavailable", (e) => chunks.push(e.data));
    recorder.addEventListener("stop", () => void finish());

    context = new AudioContext();
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    recorder.start(1000);
    const startedAt = performance.now();
    const tick = () => {
      analyser.getFloatTimeDomainData(samples);
      setLevel(samples.reduce((max, s) => Math.max(max, Math.abs(s)), 0));
      setElapsed(performance.now() - startedAt);
      frame = requestAnimationFrame(tick);
    };
    tick();
  };

  /** Runs when recording stops: by the button, or because the microphone went away. */
  const finish = async () => {
    release();
    if (disposed) return;
    setFinishing(true);
    const mime = (recorder?.mimeType || "audio/webm").split(";")[0] as string;
    const raw = new Blob(chunks, { type: mime });
    const { seekable } = await import("./pipeline");
    const blob = await seekable(raw);
    if (!disposed) props.onDone(new File([blob], fileName(mime), { type: mime }));
  };

  const stop = () => {
    if (recorder?.state === "recording") recorder.stop();
  };
  const discard = () => {
    disposed = true;
    release();
    props.onDone(null);
  };

  onMount(() =>
    start().catch((e) => {
      release();
      if (disposed) return;
      toast(`Couldn't record: ${errorMessage(e)}`);
      props.onDone(null);
    }),
  );
  onCleanup(() => {
    disposed = true;
    release();
  });

  useKeyScope("modal", () => {});
  return (
    <div class="modal-backdrop">
      <div class="modal recorder" role="dialog" aria-label="Record audio">
        <Show when={elapsed() !== null} fallback={<p class="muted">Waiting for the microphone</p>}>
          <p class="recorder-time mono">{formatDuration(elapsed() ?? 0)}</p>
          <div class="recorder-level">
            <div style={{ width: `${Math.min(1, level()) * 100}%` }} />
          </div>
        </Show>
        <div class="editor-actions">
          <button type="button" class="subtle" onClick={discard}>
            Discard
          </button>
          <button
            type="button"
            class="primary"
            ref={(el) => queueMicrotask(() => el.focus())}
            disabled={finishing()}
            onClick={stop}
          >
            {finishing() ? "Processing" : "Stop"} <kbd>Enter</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
