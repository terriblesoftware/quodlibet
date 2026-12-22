// What pages tell each other about the idea being opened.
import { createSignal } from "solid-js";
import type { IdeaId } from "../../api/types";

/** The idea most recently opened, so the list can put its cursor back there. */
export const [lastOpened, setLastOpened] = createSignal<IdeaId | null>(null);

/** What a new idea starts with, besides an empty page: files to capture, or a recording. */
export type Start = { files: readonly File[] } | "recording";

let start: Start | null = null;

export const setStart = (s: Start | null) => {
  start = s;
};

/** Hands over what the new idea starts with (once). */
export function takeStart(): Start | null {
  const s = start;
  start = null;
  return s;
}
