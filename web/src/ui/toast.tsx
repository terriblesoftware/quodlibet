// Short messages in the corner: failures that would otherwise be silent, and chances to undo.
import { createSignal, For } from "solid-js";

type Toast = { id: number; text: string; action?: { label: string; run: () => void } };

const SHOW_MS = 8000;

const [toasts, setToasts] = createSignal<readonly Toast[]>([]);
let nextId = 0;

const dismiss = (id: number) => setToasts((ts) => ts.filter((t) => t.id !== id));

export function toast(text: string, action?: Toast["action"]) {
  const id = nextId++;
  // The same message again (a retry failing the same way) replaces the old one.
  setToasts((ts) => [
    ...ts.filter((t) => t.text !== text),
    { id, text, ...(action && { action }) },
  ]);
  setTimeout(() => dismiss(id), SHOW_MS);
}

export function Toasts() {
  return (
    <div class="toasts" role="status">
      <For each={toasts()}>
        {(t) => (
          <div class="toast">
            <span>{t.text}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  dismiss(t.id);
                  t.action?.run();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" class="subtle" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
              ×
            </button>
          </div>
        )}
      </For>
    </div>
  );
}
