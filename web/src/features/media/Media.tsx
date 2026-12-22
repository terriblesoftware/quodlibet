// Rendering of image, audio and video content.
import { useQuery } from "@tanstack/solid-query";
import { createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import { useVault } from "../../api/queries";
import type { BlockContent, ContentOf } from "../../api/types";
import { blobUrl } from "../../api/upload";
import { decodeTextPreview, looksLikeText } from "../../media/textPreview";
import { formatBytes, formatDuration } from "../../ui/format";
import { Waveform } from "../../ui/Waveform";
import { TextViewer } from "./TextViewer";

export function Media(props: {
  content: BlockContent;
  /** Shown small, next to many others: load as little as possible. */
  compact?: boolean;
}) {
  return (
    <Switch>
      <Match when={props.content.kind === "image" && props.content}>
        {(c) => <ImageBlock content={c() as ContentOf<"image">} compact={props.compact === true} />}
      </Match>
      <Match when={props.content.kind === "audio" && props.content}>
        {(c) => <AudioBlock content={c() as ContentOf<"audio">} compact={props.compact === true} />}
      </Match>
      <Match when={props.content.kind === "video" && props.content}>
        {(c) => <VideoBlock content={c() as ContentOf<"video">} compact={props.compact === true} />}
      </Match>
      <Match when={props.content.kind === "file" && props.content}>
        {(c) => <FileBlock content={c() as ContentOf<"file">} compact={props.compact === true} />}
      </Match>
    </Switch>
  );
}

// Browsers allow only so many media players per page (Chromium: a few dozen on some
// devices), and the board shows every idea in full. So audio gets its player only when first
// played, and every player is released as soon as its block goes away instead of whenever
// garbage collection gets to it.
function release(el: HTMLMediaElement | undefined) {
  if (!el) return;
  el.pause();
  el.removeAttribute("src");
  el.load();
}

/**
 * Whether an element is (or has been) on screen, or close to it. The board holds every idea, so
 * what has to be fetched for a block waits until then; its place is reserved from the start.
 */
function createNear(initially: boolean): [() => boolean, (el: HTMLElement) => void] {
  const [near, setNear] = createSignal(initially);
  const watch = (el: HTMLElement) => {
    if (near()) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        setNear(true);
      },
      { rootMargin: "1000px" },
    );
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  };
  return [near, watch];
}

export function ImageBlock(props: { content: ContentOf<"image">; compact: boolean }) {
  const vault = useVault();
  const blob = () => (props.compact && props.content.thumb) || props.content.blob;
  // Opening an idea must not blank the images that were on the board a moment ago. They are
  // still at hand: either this very file, or a thumbnail to show until the large one is ready.
  const [loaded, setLoaded] = createSignal(false);
  const preview = () =>
    !props.compact && props.content.thumb && !loaded()
      ? { background: `url("${blobUrl(vault, props.content.thumb)}") 0 0 / 100% 100%` }
      : {};
  return (
    <img
      class="block-image"
      src={blobUrl(vault, blob())}
      width={props.content.width}
      height={props.content.height}
      loading={props.compact ? "lazy" : "eager"}
      decoding={props.compact || props.content.thumb ? "async" : "sync"}
      style={preview()}
      onLoad={() => setLoaded(true)}
      alt=""
    />
  );
}

export function VideoBlock(props: { content: ContentOf<"video">; compact: boolean }) {
  const vault = useVault();
  let video: HTMLVideoElement | undefined;
  onCleanup(() => release(video));
  return (
    <video
      ref={video}
      class="block-video"
      src={blobUrl(vault, props.content.blob)}
      poster={props.content.poster ? blobUrl(vault, props.content.poster) : undefined}
      width={props.content.width}
      height={props.content.height}
      preload={props.compact && props.content.poster ? "none" : "metadata"}
      controls
      playsinline
    />
  );
}

export function AudioBlock(props: { content: ContentOf<"audio">; compact: boolean }) {
  const vault = useVault();
  const [near, watch] = createNear(!props.compact);
  const [time, setTime] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  let audio: HTMLAudioElement | undefined;
  /** The player, created on first use. */
  const player = () => {
    if (audio) return audio;
    const el = new Audio(blobUrl(vault, props.content.blob));
    el.preload = "auto";
    el.addEventListener("timeupdate", () => setTime(el.currentTime));
    el.addEventListener("play", () => setPlaying(true));
    el.addEventListener("pause", () => setPlaying(false));
    el.addEventListener("ended", () => setPlaying(false));
    audio = el;
    return el;
  };
  onCleanup(() => release(audio));

  const peaks = useQuery(() => ({
    queryKey: ["peaks", vault, props.content.peaks],
    enabled: props.content.peaks != null && near(),
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async ({ signal }) => {
      const res = await fetch(blobUrl(vault, props.content.peaks ?? ""), { signal });
      if (!res.ok) throw new Error("could not load waveform");
      return new Uint8Array(await res.arrayBuffer());
    },
  }));

  const duration = () => props.content.duration_ms / 1000;
  const seek = (e: PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)) * duration();
    player().currentTime = t;
    setTime(t);
  };

  return (
    <div class="block-audio" ref={watch}>
      <button
        type="button"
        class="play"
        onClick={() => {
          const el = player();
          if (el.paused) void el.play();
          else el.pause();
        }}
        aria-label={playing() ? "Pause" : "Play"}
      >
        {playing() ? "❚❚" : "▶"}
      </button>
      <div class="audio-track">
        <Show
          when={peaks.data}
          fallback={<div class="waveform placeholder" onPointerDown={seek} />}
        >
          {(p) => <Waveform peaks={p()} playhead={time() / duration()} onPointerDown={seek} />}
        </Show>
      </div>
      <span class="muted mono">
        {formatDuration(time() * 1000)} / {formatDuration(props.content.duration_ms)}
      </span>
    </div>
  );
}

/** How much of a file the inline preview fetches, and how many lines it shows. */
const PREVIEW_FETCH = 4 * 1024;
const PREVIEW_LINES = 6;

/**
 * Any file: its name, size and a download link, plus, when it is text, a short preview of its
 * first lines (never more, however long the file). The whole text opens in a viewer.
 */
export function FileBlock(props: { content: ContentOf<"file">; compact: boolean }) {
  const vault = useVault();
  const [near, watch] = createNear(!props.compact);
  const [viewing, setViewing] = createSignal(false);
  const url = () => blobUrl(vault, props.content.blob);
  const downloadUrl = () => `${url()}?download=${encodeURIComponent(props.content.name)}`;

  // Only the first bytes are fetched (a Range request), however big the file is.
  const preview = useQuery(() => ({
    queryKey: ["file-preview", vault, props.content.blob],
    enabled: near(),
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async ({ signal }) => {
      const res = await fetch(url(), {
        headers: { Range: `bytes=0-${PREVIEW_FETCH - 1}` },
        signal,
      });
      if (!res.ok) throw new Error(`could not load the file (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const text = decodeTextPreview(bytes, props.content.size > bytes.length);
      return text === null ? null : { lines: text.split("\n").slice(0, PREVIEW_LINES).join("\n") };
    },
  }));

  // Until the preview is there, what it will need keeps its place, so that nothing moves.
  const awaited = () => preview.isPending && looksLikeText(props.content);

  const open = (e: Event) => {
    e.preventDefault();
    setViewing(true);
  };

  return (
    <div class="block-file" ref={watch}>
      <div class="file-head">
        <span class="file-name" title={props.content.name}>
          {props.content.name}
        </span>
        <span class="muted">
          {formatBytes(props.content.size)}
          {props.content.mime && props.content.mime !== "application/octet-stream"
            ? `, ${props.content.mime}`
            : ""}
        </span>
        <span class="file-actions">
          <Show when={preview.data || awaited()}>
            <button type="button" class="link file-open" onClick={open}>
              Open
            </button>
          </Show>
          <a class="file-download" href={downloadUrl()} download={props.content.name}>
            Download
          </a>
        </span>
      </div>
      <Show
        when={preview.data}
        fallback={
          <Show when={awaited()}>
            <div class="file-preview" />
          </Show>
        }
      >
        {(p) => (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard opens files with Enter (the "Open" button and the editor's activate)
          <pre class="file-preview" title="Open" onClick={open}>
            {p().lines}
          </pre>
        )}
      </Show>
      <Show when={viewing()}>
        <TextViewer
          url={url()}
          downloadUrl={downloadUrl()}
          name={props.content.name}
          size={props.content.size}
          onClose={() => setViewing(false)}
        />
      </Show>
    </div>
  );
}
