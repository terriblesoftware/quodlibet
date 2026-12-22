// The global keyboard dispatcher. Components push *scopes* (a context plus a command
// handler); the innermost scope receives commands from its context's bindings, and the
// global bindings apply everywhere. Keys typed into text fields are left alone.
import { onCleanup, onMount } from "solid-js";
import { BINDINGS, type Binding, type Command, type Context } from "./bindings";
import { isTextEntry, keyFromEvent } from "./keys";
import { IDLE, type SeqState, step } from "./sequence";

export type CommandHandler = (command: Command, count: number) => void;

type Scope = { readonly context: Context; readonly handler: CommandHandler };

const SEQUENCE_TIMEOUT_MS = 1000;

const scopes: Scope[] = [];
let globalHandler: CommandHandler | null = null;
let state: SeqState = IDLE;
let timer: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function activeBindings(): readonly Binding[] {
  const top = scopes.at(-1);
  // Under a dialog with its own controls, nothing on the page behind it may react.
  if (top?.context === "modal") return [];
  // The innermost scope's bindings shadow global ones with the same keys.
  return top ? [...BINDINGS[top.context], ...BINDINGS.global] : BINDINGS.global;
}

function dispatch(command: Command, count: number) {
  const top = scopes.at(-1);
  const isGlobal = BINDINGS.global.some((b) => b.command === command);
  if (isGlobal) globalHandler?.(command, count);
  else top?.handler(command, count);
}

/**
 * Whether the key presses the control the user tabbed to ("Cancel"), which must win over what
 * the key means on the page ("confirm"). A control that merely kept the focus after a mouse
 * click (`:focus`, but not `:focus-visible`) doesn't count: keys still go to the page then.
 */
function pressesControl(key: string, target: EventTarget | null): boolean {
  if (!(target instanceof Element) || !target.matches(":focus-visible")) return false;
  if (key === "Enter") return target.matches("button, a[href], summary");
  return key === "Space" && target.matches("button, summary, input");
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || isTextEntry(e.target)) return;
  const key = keyFromEvent(e);
  if (key === null || pressesControl(key, e.target)) return;
  const result = step(state, key, activeBindings());
  state = result.state;
  clearTimeout(timer);
  if (state !== IDLE) {
    timer = setTimeout(() => {
      state = IDLE;
    }, SEQUENCE_TIMEOUT_MS);
  }
  if (result.consumed) e.preventDefault();
  if (result.fire) dispatch(result.fire.command, result.fire.count);
}

// One window listener for the app's lifetime. (It used to be reference-counted by mount and
// cleanup, but Solid runs `onCleanup` without `onMount` for a component created and disposed
// in the same update, which a field's scope does when it goes straight into insert mode: the
// count went wrong and the listener was removed while scopes were still active. With no
// scopes and no global handler, a key simply does nothing.)
function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener("keydown", onKeyDown);
}

/** Pushes a keyboard scope for the lifetime of the calling component. */
export function useKeyScope(context: Context, handler: CommandHandler): void {
  const scope: Scope = { context, handler };
  onMount(() => {
    scopes.push(scope);
    state = IDLE;
    listen();
  });
  onCleanup(() => {
    const i = scopes.lastIndexOf(scope);
    if (i !== -1) scopes.splice(i, 1);
    state = IDLE;
  });
}

/** Installs the handler for global bindings (help etc.) for the calling component's lifetime. */
export function useGlobalKeys(handler: CommandHandler): void {
  onMount(() => {
    globalHandler = handler;
    listen();
  });
  onCleanup(() => {
    if (globalHandler === handler) globalHandler = null;
  });
}
