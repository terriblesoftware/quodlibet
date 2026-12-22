import { describe, expect, it } from "vitest";
import { createActor } from "xstate";
import type { IdeaId } from "../api/types";
import { browseMachine } from "./browse";
import { ideaMachine } from "./idea";

const iid = (n: number) => `0000000000000000000000000${n}` as IdeaId;

describe("browse machine", () => {
  it("moves the cursor and opens the selected idea", () => {
    const a = createActor(browseMachine).start();
    const opened: IdeaId[] = [];
    a.on("open", (e) => opened.push(e.id));
    a.send({ type: "items", ids: [iid(1), iid(2), iid(3)] });
    a.send({ type: "cursor", command: "cursor.down", count: 5 });
    expect(a.getSnapshot().context.selected).toBe(2);
    a.send({ type: "open" });
    expect(opened).toEqual([iid(3)]);
  });

  it("keeps the cursor on the same idea when the list changes", () => {
    const a = createActor(browseMachine).start();
    a.send({ type: "items", ids: [iid(1), iid(2), iid(3)] });
    a.send({ type: "cursor", command: "cursor.down", count: 1 });
    a.send({ type: "items", ids: [iid(0), iid(1), iid(2), iid(3)] });
    expect(a.getSnapshot().context.selected).toBe(2);
    a.send({ type: "items", ids: [iid(0)] });
    expect(a.getSnapshot().context.selected).toBe(0);
  });

  it("requires confirmation to delete, and deletes the idea that was selected then", () => {
    const a = createActor(browseMachine).start();
    const deleted: IdeaId[] = [];
    a.on("delete", (e) => deleted.push(e.id));
    a.send({ type: "items", ids: [iid(1), iid(2)] });
    a.send({ type: "delete" });
    expect(a.getSnapshot().value).toBe("confirmingDelete");
    a.send({ type: "cursor", command: "cursor.down", count: 1 }); // ignored while confirming
    a.send({ type: "confirm" });
    expect(deleted).toEqual([iid(1)]);
    a.send({ type: "delete" });
    a.send({ type: "cancel" });
    expect(deleted).toHaveLength(1);
  });

  it("asks for more items near the end", () => {
    const a = createActor(browseMachine).start();
    let near = 0;
    a.on("nearEnd", () => near++);
    a.send({ type: "items", ids: Array.from({ length: 20 }, (_, i) => iid(i)) });
    a.send({ type: "cursor", command: "cursor.down", count: 1 });
    expect(near).toBe(0);
    a.send({ type: "cursor", command: "cursor.last", count: 1 });
    expect(near).toBe(1);
  });
});

describe("idea machine", () => {
  const start = (startInInsert = false) => {
    const emitted: unknown[] = [];
    const a = createActor(ideaMachine, { input: { startInInsert } });
    a.on("*", (e) => emitted.push(e));
    a.start();
    return { a, emitted };
  };

  it("opens in normal mode; new or empty ideas start inserting", () => {
    expect(start().a.getSnapshot().value).toBe("normal");
    expect(start(true).a.getSnapshot().value).toBe("insert");
  });

  it("toggles select mode and returns to normal after an edit", () => {
    const { a } = start();
    a.send({ type: "toggleSelect" });
    expect(a.getSnapshot().value).toBe("select");
    a.send({ type: "edited" });
    expect(a.getSnapshot().value).toBe("normal");
    a.send({ type: "toggleSelect" });
    a.send({ type: "escape" });
    expect(a.getSnapshot().value).toBe("normal");
  });

  it("enters insert mode from normal and select, and Esc comes back to normal", () => {
    const { a, emitted } = start();
    a.send({ type: "insert", at: "below" });
    expect(a.getSnapshot().value).toBe("insert");
    a.send({ type: "activate" }); // ignored while inserting
    a.send({ type: "leaveInsert" });
    a.send({ type: "toggleSelect" });
    a.send({ type: "changed", pos: 7 });
    expect(a.getSnapshot().value).toBe("insert");
    expect(emitted).toEqual([
      { type: "enterInsert", at: "below" },
      { type: "enterInsertAt", pos: 7 },
    ]);
  });

  it("a click below the text starts writing there, whatever the mode", () => {
    for (const setup of [[], [{ type: "insert", at: "start" }], [{ type: "editTags" }]] as const) {
      const { a, emitted } = start();
      for (const e of setup) a.send(e);
      a.send({ type: "insertAt", pos: 9 });
      expect(a.getSnapshot().value).toBe("insert");
      expect(emitted.at(-1)).toEqual({ type: "enterInsertAt", pos: 9 });
    }
  });

  it("can be deleted from every mode (the button is there in all of them)", () => {
    const modes = [
      [],
      [{ type: "toggleSelect" }],
      [{ type: "insert", at: "end" }],
      [{ type: "editTags" }],
    ] as const;
    for (const setup of modes) {
      const { a } = start();
      for (const e of setup) a.send(e);
      a.send({ type: "delete" });
      expect(a.getSnapshot().value).toBe("confirmingDelete");
    }
  });

  it("activates media only outside insert mode", () => {
    const { a, emitted } = start();
    a.send({ type: "activate" });
    expect(emitted).toEqual([{ type: "activate" }]);
  });

  it("the tags are the line above the text", () => {
    const { a } = start();
    a.send({ type: "toTags" });
    expect(a.getSnapshot().value).toBe("tags");
    a.send({ type: "activate" }); // the tags line handles its own keys
    expect(a.getSnapshot().value).toBe("tags");
    a.send({ type: "fromTags" });
    expect(a.getSnapshot().value).toBe("normal");
  });

  it("Space t or a click reaches the tags from normal, select and insert mode", () => {
    for (const setup of [
      [],
      [{ type: "toggleSelect" }],
      [{ type: "insert", at: "end" }],
    ] as const) {
      const { a } = start();
      for (const e of setup) a.send(e);
      a.send({ type: "editTags" });
      expect(a.getSnapshot().value).toBe("tags");
    }
  });

  it("deletes only after confirmation", () => {
    const { a, emitted } = start();
    a.send({ type: "delete" });
    a.send({ type: "cancel" });
    a.send({ type: "delete" });
    a.send({ type: "confirm" });
    expect(emitted).toEqual([{ type: "deleteIdea" }]);
    expect(a.getSnapshot().value).toBe("normal");
  });
});
