// A file's text in a modal (like a chat app's file preview): scrollable, selectable and
// copyable as ordinary text. Rendered in a portal, outside the card or the editor, so neither
// the board's clicks nor the editor's contenteditable interfere with selecting text.
import { useQuery } from "@tanstack/solid-query";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { useKeyScope } from "../../keymap/scope";
import { decodeTextPreview } from "../../media/textPreview";
import { formatBytes } from "../../ui/format";

/** The most the viewer loads; anything bigger is for downloading. */
export const VIEWER_BYTES = 4 * 1024 * 1024;

const LINE_PX = 20;

export function TextViewer(props: {
  url: string;
  downloadUrl: string;
  name: string;
  size: number;
  onClose: () => void;
}) {
  let body: HTMLPreElement | undefined;
  const [copied, setCopied] = createSignal(false);

  const text = useQuery(() => ({
    queryKey: ["file-text", props.url],
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
    queryFn: async ({ signal }) => {
      const res = await fetch(props.url, {
        headers: { Range: `bytes=0-${VIEWER_BYTES - 1}` },
        signal,
      });
      if (!res.ok) throw new Error(`could not load the file (${res.status})`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const truncated = props.size > bytes.length;
      return { text: decodeTextPreview(bytes, truncated) ?? "", truncated };
    },
  }));

  const copyAll = () => {
    const t = text.data?.text;
    if (!t) return;
    void navigator.clipboard?.writeText(t).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const scroll = (top: number, absolute = false) =>
    body?.scrollTo({ top: absolute ? top : body.scrollTop + top });
  useKeyScope("viewer", (command, count) => {
    const page = (body?.clientHeight ?? 400) / 2;
    switch (command) {
      case "cursor.down":
        return scroll(LINE_PX * count);
      case "cursor.up":
        return scroll(-LINE_PX * count);
      case "cursor.halfPageDown":
        return scroll(page * count);
      case "cursor.halfPageUp":
        return scroll(-page * count);
      case "cursor.first":
        return scroll(0, true);
      case "cursor.last":
        return scroll(body?.scrollHeight ?? 0, true);
      case "edit.yank":
        return copyAll();
      case "back":
        return props.onClose();
    }
  });

  // The page behind stays where it is.
  onMount(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    onCleanup(() => {
      document.body.style.overflow = previous;
    });
    body?.focus({ preventScroll: true });
  });

  return (
    <Portal>
      <div
        class="modal-backdrop"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) props.onClose();
        }}
      >
        <div class="modal text-viewer" role="dialog" aria-label={props.name}>
          <header class="modal-header">
            <span class="file-name">{props.name}</span>
            <span class="muted">{formatBytes(props.size)}</span>
            <span class="viewer-actions">
              <button type="button" class="link" onClick={copyAll} disabled={!text.data}>
                {copied() ? "Copied" : "Copy"}
              </button>
              <a href={props.downloadUrl} download={props.name}>
                Download
              </a>
              <button
                type="button"
                class="link"
                onClick={() => props.onClose()}
                title="Close (Esc)"
              >
                Close
              </button>
            </span>
          </header>
          <Show when={text.error}>
            <p class="error">Couldn't load the file: {String(text.error)}</p>
          </Show>
          <pre
            class="viewer-text"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrollable region must be focusable to scroll with the keyboard
            tabIndex={0}
            ref={(el) => {
              body = el;
            }}
          >
            {text.data?.text ?? (text.isPending ? "Loading…" : "")}
          </pre>
          <Show when={text.data?.truncated}>
            <p class="muted viewer-note">
              Showing the first {formatBytes(VIEWER_BYTES)} of {formatBytes(props.size)}. Download
              the file for the rest.
            </p>
          </Show>
        </div>
      </div>
    </Portal>
  );
}
