import { For } from "solid-js";
import { BINDINGS, type Binding, type Context } from "../../keymap/bindings";
import { displayKeys } from "../../keymap/keys";
import { useKeyScope } from "../../keymap/scope";

const SECTIONS: readonly { context: Context; title: string }[] = [
  { context: "board", title: "Board" },
  { context: "browse", title: "List" },
  { context: "idea", title: "Idea" },
  { context: "line", title: "Filter and tags" },
  { context: "viewer", title: "File viewer" },
  { context: "trash", title: "Trash" },
  { context: "settings", title: "Settings" },
  { context: "global", title: "Everywhere" },
];

/** Merges bindings with the same command into one row ("j ↓  Next idea"). */
function rows(bindings: readonly Binding[]) {
  const byCommand = new Map<string, { keys: string[]; help: string }>();
  for (const b of bindings) {
    const row = byCommand.get(b.command) ?? { keys: [], help: b.help };
    row.keys.push(displayKeys(b.keys));
    byCommand.set(b.command, row);
  }
  return [...byCommand.values()];
}

export function HelpOverlay(props: { onClose: () => void }) {
  useKeyScope("confirm", (command) => {
    if (command === "cancel" || command === "confirm") props.onClose();
  });
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes via the key scope
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking the backdrop dismisses
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div class="modal help" role="dialog" aria-label="Keyboard shortcuts">
        <header class="modal-header">
          <h2>Keyboard</h2>
          <span class="muted">
            counts go first, as in Helix: <kbd>5j</kbd>
          </span>
        </header>
        <div class="help-grid">
          <For each={SECTIONS}>
            {(s) => (
              <section>
                <h3>{s.title}</h3>
                <dl>
                  <For each={rows(BINDINGS[s.context])}>
                    {(r) => (
                      <>
                        <dt>
                          <For each={r.keys}>{(k) => <kbd>{k}</kbd>}</For>
                        </dt>
                        <dd>{r.help}</dd>
                      </>
                    )}
                  </For>
                </dl>
              </section>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
