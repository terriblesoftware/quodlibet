import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { useGlobalKeys, useKeyScope } from "./scope";

const tick = () => new Promise((r) => setTimeout(r, 0));
const press = (key: string) => window.dispatchEvent(new KeyboardEvent("keydown", { key }));

describe("key scopes", () => {
  it("keep the keyboard alive when a scope is disposed before it mounted", async () => {
    const global = vi.fn();
    const disposeApp = createRoot((dispose) => {
      useGlobalKeys(global);
      return dispose;
    });
    await tick();

    // A field's scope that appears and disappears in the same update (f on an empty filter
    // goes straight to insert mode): its cleanup runs, its mount never does.
    createRoot((dispose) => {
      useKeyScope("line", () => {});
      dispose();
    });
    await tick();
    // An ordinary scope coming and going (a dialog).
    const disposeDialog = createRoot((dispose) => {
      useKeyScope("confirm", () => {});
      return dispose;
    });
    await tick();
    disposeDialog();

    press("?");
    expect(global).toHaveBeenCalledWith("help.toggle", 1);
    disposeApp();
  });

  it("nothing on the page reacts under a dialog", async () => {
    const page = vi.fn();
    const dispose = createRoot((d) => {
      useGlobalKeys(page);
      useKeyScope("idea", page);
      useKeyScope("modal", page);
      return d;
    });
    await tick();
    for (const k of ["g", "s", "?", "j"]) press(k);
    expect(page).not.toHaveBeenCalled();
    dispose();
  });

  it("Enter presses the control the user tabbed to instead of confirming", async () => {
    const confirm = vi.fn();
    const dispose = createRoot((d) => {
      useKeyScope("confirm", confirm);
      return d;
    });
    await tick();
    const cancel = document.createElement("button");
    document.body.append(cancel);
    const enter = () =>
      cancel.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    const visible = vi.spyOn(cancel, "matches").mockReturnValue(true);
    enter();
    expect(confirm).not.toHaveBeenCalled();
    // Merely clicked earlier: the key belongs to the page.
    visible.mockReturnValue(false);
    enter();
    expect(confirm).toHaveBeenCalledWith("confirm", 1);
    cancel.remove();
    dispose();
  });
});
