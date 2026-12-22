import { useTags } from "../api/queries";
import type { TagName } from "../api/types";

/** Completes the tag being typed; the most used tags come first. */
export function useTagCompletion(): (word: string) => TagName[] {
  const tags = useTags();
  return (word) =>
    (tags.data ?? [])
      .filter((t) => t.name.startsWith(word) && t.name !== word)
      .sort((a, b) => b.count - a.count)
      .map((t) => t.name);
}
