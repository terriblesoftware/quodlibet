// A single-line text field driven like Helix: normal mode (motions, selections, edits; the
// text is shown with a block cursor), select mode (`v`), and insert mode (a real <input>).
//
// While the field is `active` and not inserting, it owns the keyboard (the `line` key
// scope); `j`/`k` and `Esc` in normal mode are handed to the parent, which decides where the
// cursor goes next. The selection persists for as long as the field exists, so coming back
// to it finds the cursor where it was left.
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Sel } from "../../editor/helix/model";
import type { Command } from "../../keymap/bindings";
import { useKeyScope } from "../../keymap/scope";
import { clampSel, type LineCommand, lineChars, runLine, selFromCaret } from "./line";

export type LineMode = "normal" | "select" | "insert";

export type HelixLineHandle = {
  /** Starts inserting with the caret at `offset` (default: the end). */
  enterInsert: (offset?: number) => void;
};

/** One register for all lines, like Helix's default register. */
let register = "";

/** Cursor positions of fields that outlive their component (the filter, across visits). */
const remembered = new Map<string, Sel>();

const COMMANDS: Partial<Record<Command, LineCommand>> = {
  "move.left": "left",
  "move.right": "right",
  "word.next": "wordNext",
  "word.end": "wordEnd",
  "word.prev": "wordPrev",
  "WORD.next": "WORDNext",
  "WORD.end": "WORDEnd",
  "WORD.prev": "WORDPrev",
  "line.start": "lineStart",
  "line.end": "lineEnd",
  "select.line": "selectAll",
  "select.collapse": "collapse",
  "edit.delete": "delete",
  "edit.change": "change",
  "edit.yank": "yank",
  "edit.pasteAfter": "pasteAfter",
  "edit.pasteBefore": "pasteBefore",
  "insert.start": "insertBefore",
  "insert.end": "insertAfter",
  "insert.lineStart": "insertLineStart",
  "insert.lineEnd": "insertLineEnd",
};

const EDITS: ReadonlySet<LineCommand> = new Set([
  "delete",
  "change",
  "yank",
  "pasteAfter",
  "pasteBefore",
]);

export function HelixLine(props: {
  value: string;
  /** Every change to the text (typing, or an edit in normal mode). */
  onInput: (value: string) => void;
  /** The text is settled: insert mode was left, or a normal-mode edit happened. */
  onCommit: (value: string) => void;
  /** Whether the cursor is in this field. */
  active: boolean;
  /** A click on the field: the parent should make it active (insert mode follows). */
  onActivate: () => void;
  /** `Esc` in normal mode. */
  onEscape: () => void;
  onDown?: () => void;
  onUp?: () => void;
  onModeChange?: (mode: LineMode) => void;
  /** Completions for the word being typed, at the end of `before` (Tab takes the first). */
  complete?: (word: string, before: string) => readonly string[];
  placeholder: string;
  label: string;
  invalid?: boolean;
  ref?: (handle: HelixLineHandle) => void;
  /** Remember the cursor under this key when the field is unmounted and mounted again. */
  persistKey?: string;
  /** `A` adds a space before appending when the text doesn't end in one (word lists). */
  spaceBeforeAppend?: boolean;
}) {
  const [mode, setMode] = createSignal<LineMode>("normal");
  const [sel, setSel] = createSignal<Sel>(
    (props.persistKey && remembered.get(props.persistKey)) || { anchor: 0, head: 0 },
  );
  createEffect(() => {
    if (props.persistKey) remembered.set(props.persistKey, sel());
  });
  const [caret, setCaret] = createSignal(0);
  let input: HTMLInputElement | undefined;
  let pendingCaret: number | null = null;

  createEffect(() => props.onModeChange?.(mode()));
  // The text can change from outside (history navigation); keep the cursor inside it.
  createEffect(() => setSel((s) => clampSel(props.value, s)));

  const enterInsert = (offset?: number) => {
    pendingCaret = offset ?? props.value.length;
    setMode("insert");
    // The input mounts on the mode change; place the caret once it exists.
    queueMicrotask(() => {
      if (!input) return;
      input.focus();
      const at = pendingCaret ?? input.value.length;
      input.setSelectionRange(at, at);
      setCaret(at);
      pendingCaret = null;
    });
  };
  props.ref?.({ enterInsert });

  const leaveInsert = () => {
    if (mode() !== "insert") return;
    const at = input?.selectionStart ?? props.value.length;
    setSel(selFromCaret(props.value, at));
    setMode("normal");
    props.onCommit(props.value);
  };

  const onCommand = (command: Command, count: number) => {
    const cmd = COMMANDS[command];
    if (cmd) {
      const result = runLine(
        { text: props.value, sel: sel() },
        cmd,
        count,
        mode() === "select",
        register,
        { spaceBeforeAppend: props.spaceBeforeAppend === true },
      );
      if (result.yanked !== undefined) {
        register = result.yanked;
        navigator.clipboard?.writeText(result.yanked).catch(() => {});
      }
      setSel(result.sel);
      if (result.text !== props.value) {
        props.onInput(result.text);
        if (result.insertAt === undefined) props.onCommit(result.text);
      }
      if (EDITS.has(cmd) && mode() === "select") setMode("normal");
      if (result.insertAt !== undefined) enterInsert(result.insertAt);
      return;
    }
    switch (command) {
      case "mode.select":
        setMode(mode() === "select" ? "normal" : "select");
        return;
      case "cursor.down":
        props.onDown?.();
        return;
      case "cursor.up":
        props.onUp?.();
        return;
      case "escape":
        if (mode() === "select") setMode("normal");
        else props.onEscape();
        return;
    }
  };

  const word = () =>
    /#?[\p{L}\p{N}\-_./:]*$/u.exec(props.value.slice(0, caret()))?.[0]?.toLowerCase() ?? "";
  const suggestions = createMemo(() => {
    const w = word();
    if (mode() !== "insert" || !w || !props.complete) return [];
    return props.complete(w, props.value.slice(0, caret())).slice(0, 6);
  });
  const completeWith = (name: string) => {
    const before = props.value.slice(0, caret() - word().length);
    const after = props.value.slice(caret()).replace(/^\S*/, "");
    const next = `${before}${name} ${after.trimStart()}`;
    const at = before.length + name.length + 1;
    props.onInput(next);
    queueMicrotask(() => {
      input?.setSelectionRange(at, at);
      setCaret(at);
    });
  };

  const chars = createMemo(() => lineChars(props.value));
  const inSel = (i: number) => {
    const s = sel();
    return i >= Math.min(s.anchor, s.head) && i <= Math.max(s.anchor, s.head);
  };

  return (
    <div
      class="hx-line"
      classList={{
        active: props.active,
        invalid: props.invalid === true,
        inserting: mode() === "insert",
      }}
    >
      <Show when={props.active && mode() !== "insert"}>
        <LineKeys onCommand={onCommand} />
      </Show>
      <Show
        when={mode() === "insert"}
        fallback={
          // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard reaches the field with its own key (f, or k from the text)
          // biome-ignore lint/a11y/useSemanticElements: a read-only rendering of the value with a block cursor; the real <input> appears in insert mode
          <div
            class="hx-line-text"
            role="textbox"
            aria-label={props.label}
            aria-readonly="true"
            tabIndex={-1}
            onClick={(e) => {
              const i = Number((e.target as HTMLElement).dataset["i"] ?? chars().length - 1);
              props.onActivate();
              enterInsert(chars()[i]?.pos ?? props.value.length);
            }}
          >
            <Show
              when={props.value !== "" || props.active}
              fallback={<span class="placeholder">{props.placeholder}</span>}
            >
              <For each={chars()}>
                {(c, i) => (
                  <span
                    data-i={i()}
                    classList={{
                      "hx-cursor": props.active && i() === sel().head,
                      "hx-sel": props.active && i() !== sel().head && inSel(i()),
                      "hx-eol": c.kind === "eol",
                    }}
                  >
                    {c.kind === "eol" ? " " : c.c}
                  </span>
                )}
              </For>
            </Show>
          </div>
        }
      >
        <input
          ref={(el) => {
            input = el;
          }}
          value={props.value}
          spellcheck={false}
          autocomplete="off"
          aria-label={props.label}
          aria-invalid={props.invalid === true}
          placeholder={props.placeholder}
          onInput={(e) => {
            props.onInput(e.currentTarget.value);
            setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length);
          }}
          onKeyUp={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              leaveInsert();
            } else if (e.key === "Tab" && suggestions()[0]) {
              e.preventDefault();
              completeWith(suggestions()[0] ?? "");
            }
          }}
          onBlur={leaveInsert}
        />
        <Show when={suggestions().length > 0}>
          <ul class="suggestions">
            <For each={suggestions()}>
              {(s, i) => (
                <li>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      completeWith(s);
                    }}
                  >
                    {s}
                    <Show when={i() === 0}>
                      <kbd>Tab</kbd>
                    </Show>
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </Show>
    </div>
  );
}

/** The field's key scope, mounted only while it owns the keyboard. */
function LineKeys(props: { onCommand: (command: Command, count: number) => void }) {
  useKeyScope("line", (command, count) => props.onCommand(command, count));
  return null;
}
