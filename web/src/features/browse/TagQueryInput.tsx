// The filter: words (in texts and tags), `#tags`, `"quoted text"` and properties (`has:audio`,
// see `query.rs`). A Helix line: `f` on the
// board puts the cursor here (where it was left), motions and edits work as in the editor,
// insert mode types; `Esc` in normal mode goes back to the board. An empty filter starts in
// insert mode. Searching is live while typing (debounced) and immediate on leaving insert mode.
// A server-reported parse error is shown with its exact span highlighted.
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import type { BlockKind, ErrorBody } from "../../api/types";
import { HelixLine, type HelixLineHandle, type LineMode } from "../../ui/helixLine/HelixLine";
import { useTagCompletion } from "../tags";

const DEBOUNCE_MS = 250;

/** Words with a meaning of their own in the query language. */
const PROPERTIES = [
  ...(["text", "image", "audio", "video", "file"] satisfies BlockKind[]).map((k) => `has:${k}`),
  "is:untagged",
];

export function TagQueryInput(props: {
  value: string;
  error: ErrorBody | null;
  onSubmit: (q: string) => void;
  /** Whether the cursor is in the filter. */
  active: boolean;
  onActivate: () => void;
  onLeave: () => void;
  onModeChange?: (mode: LineMode) => void;
  ref?: (handle: HelixLineHandle) => void;
}) {
  const completeTag = useTagCompletion();
  const [draft, setDraft] = createSignal(props.value);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));

  // External changes (back/forward navigation) win over the draft. Our own submissions come
  // back trimmed, and must not take away the space just typed.
  createEffect(
    on(
      () => props.value,
      (v) => {
        if (v !== draft().trim()) setDraft(v);
      },
      { defer: true },
    ),
  );

  // An empty filter has nothing to move around in: entering it goes straight to typing.
  let line: HelixLineHandle | undefined;
  createEffect(
    on(
      () => props.active,
      (active) => {
        if (active && draft() === "") line?.enterInsert(0);
      },
      { defer: true },
    ),
  );

  const submit = (q: string) => {
    clearTimeout(timer);
    props.onSubmit(q.trim());
  };

  const highlighted = () => {
    const span = props.error?.span;
    if (!span) return null;
    // Spans are UTF-16 offsets, which is exactly how JS strings index.
    const q = props.value;
    return {
      before: q.slice(0, span.start),
      bad: q.slice(span.start, span.end) || " ",
      after: q.slice(span.end),
    };
  };

  return (
    <div class="tag-query">
      <HelixLine
        value={draft()}
        onInput={(v) => {
          setDraft(v);
          clearTimeout(timer);
          timer = setTimeout(() => props.onSubmit(v.trim()), DEBOUNCE_MS);
        }}
        onCommit={submit}
        active={props.active}
        onActivate={props.onActivate}
        onEscape={props.onLeave}
        {...(props.onModeChange ? { onModeChange: props.onModeChange } : {})}
        ref={(h) => {
          line = h;
          props.ref?.(h);
        }}
        // Inside quotes it is text, not a tag.
        complete={(word, before) =>
          before.split('"').length % 2 === 0
            ? []
            : [
                // Choosing a tag means that tag, not the word.
                ...completeTag(word.replace(/^#/, "")).map((t) => `#${t}`),
                ...PROPERTIES.filter((p) => p.startsWith(word) && p !== word),
              ]
        }
        persistKey="filter"
        spaceBeforeAppend
        placeholder='Filter (f), e.g. melody #tag "some text" has:audio !done'
        label="Filter by tags and text"
        invalid={props.error !== null}
      />
      <Show when={props.error}>
        {(err) => (
          <p class="error query-error">
            <Show when={highlighted()}>
              {(h) => (
                <code>
                  {h().before}
                  <mark>{h().bad}</mark>
                  {h().after}
                </code>
              )}
            </Show>{" "}
            {err().message}
          </p>
        )}
      </Show>
    </div>
  );
}
