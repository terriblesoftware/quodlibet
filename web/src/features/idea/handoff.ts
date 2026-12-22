// What pages tell each other about the idea being opened.
import { createSignal } from "solid-js";
import type { IdeaId } from "../../api/types";

/** The idea most recently opened, so the list can put its cursor back there. */
export const [lastOpened, setLastOpened] = createSignal<IdeaId | null>(null);

/** Files a new idea starts with (dropped or pasted on the board). */
let startFiles: readonly File[] = [];

export const setStartFiles = (files: readonly File[]) => {
  startFiles = files;
};

/** Hands over the files the new idea starts with (once). */
export function takeStartFiles(): readonly File[] {
  const files = startFiles;
  startFiles = [];
  return files;
}
