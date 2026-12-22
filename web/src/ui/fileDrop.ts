// Files dropped or pasted anywhere on the page. Without this, dropping a file next to a drop
// target makes the browser leave the app and open the file.
import { onCleanup, onMount } from "solid-js";
import { isTextEntry } from "../keymap/keys";

export type Point = { left: number; top: number };

export function usePageFiles(opts: {
  /** `at` is where they were dropped, or null when pasted. */
  onFiles: (files: File[], at: Point | null) => void;
  /** Text pasted outside of any text field. */
  onText?: (text: string) => void;
}) {
  // Browsers offer an image dragged from the page itself as a file, too.
  let internal = false;
  const dragstart = () => {
    internal = true;
  };
  const dragend = () => {
    internal = false;
  };
  const dragover = (e: DragEvent) => {
    if (!internal && e.dataTransfer?.types.includes("Files")) e.preventDefault();
  };
  // The editor handles events of its own first, and marks them as handled.
  const drop = (e: DragEvent) => {
    if (e.defaultPrevented || internal) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    e.preventDefault();
    opts.onFiles(files, { left: e.clientX, top: e.clientY });
  };
  const paste = (e: ClipboardEvent) => {
    if (e.defaultPrevented || isTextEntry(e.target)) return;
    const files = [...(e.clipboardData?.files ?? [])];
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (files.length > 0) opts.onFiles(files, null);
    else if (opts.onText && text.trim()) opts.onText(text);
    else return;
    e.preventDefault();
  };
  onMount(() => {
    window.addEventListener("dragstart", dragstart);
    window.addEventListener("dragend", dragend);
    window.addEventListener("dragover", dragover);
    window.addEventListener("drop", drop);
    window.addEventListener("paste", paste);
  });
  onCleanup(() => {
    window.removeEventListener("dragstart", dragstart);
    window.removeEventListener("dragend", dragend);
    window.removeEventListener("dragover", dragover);
    window.removeEventListener("drop", drop);
    window.removeEventListener("paste", paste);
  });
}
