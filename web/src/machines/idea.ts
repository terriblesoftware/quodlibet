// The idea page, Helix style:
//
//   normal ──v──> select ──v/Esc──> normal        (motions move or extend the selection)
//   normal/select ──i a o O c, click below──> insert ──Esc──> normal
//   The tags are a Helix line above the text (ui/helixLine), with its own normal/insert:
//   normal ──k (once, from the first line)──> tags ──j──> normal
//   normal/select/insert ──Space t, click on the tags──> tags
//   normal ──Space D──> confirmingDelete ──confirm (emits deleteIdea) / cancel──> normal
//
// New and empty ideas start in insert mode (the page applies the initial mode once the editor
// exists). The selection itself lives in the editor
// (editor/helix); this machine only decides the mode and emits what the editor should do.
import { enqueueActions, setup } from "xstate";

/** Where insert mode puts the cursor: before/after the selection, or on a new line. */
export type InsertAt = "start" | "end" | "below" | "above";

export type IdeaEvent =
  | { type: "insert"; at: InsertAt }
  | { type: "insertAt"; pos: number }
  /** `c`: the editor already deleted the selection; insert where it was. */
  | { type: "changed"; pos: number }
  | { type: "leaveInsert" }
  | { type: "toggleSelect" }
  | { type: "escape" }
  /** An edit (d, y) in select mode returns to normal mode, as in Helix. */
  | { type: "edited" }
  | { type: "activate" }
  /** `k` on the first line of text (only a single step gets there). */
  | { type: "toTags" }
  /** `j` from the tags line. */
  | { type: "fromTags" }
  /** Space t, or a click on the tags: go to the tags line (the page starts inserting). */
  | { type: "editTags" }
  | { type: "cancel" }
  | { type: "delete" }
  | { type: "confirm" };

export type IdeaEmitted =
  | { type: "enterInsert"; at: InsertAt }
  | { type: "enterInsertAt"; pos: number }
  | { type: "activate" }
  | { type: "deleteIdea" };

export const ideaMachine = setup({
  types: {
    events: {} as IdeaEvent,
    emitted: {} as IdeaEmitted,
    input: {} as { startInInsert: boolean },
    context: {} as { startInInsert: boolean },
  },
  actions: {
    emitEnterInsert: enqueueActions(({ event, enqueue }) => {
      if (event.type === "insert") enqueue.emit({ type: "enterInsert", at: event.at });
      if (event.type === "insertAt" || event.type === "changed")
        enqueue.emit({ type: "enterInsertAt", pos: event.pos });
    }),
    emitActivate: enqueueActions(({ enqueue }) => enqueue.emit({ type: "activate" })),
  },
}).createMachine({
  id: "idea",
  context: ({ input }) => ({ startInInsert: input.startInInsert }),
  initial: "start",
  states: {
    start: {
      always: [
        { guard: ({ context }) => context.startInInsert, target: "insert" },
        { target: "normal" },
      ],
    },
    normal: {
      on: {
        insert: { target: "insert", actions: "emitEnterInsert" },
        insertAt: { target: "insert", actions: "emitEnterInsert" },
        changed: { target: "insert", actions: "emitEnterInsert" },
        activate: { actions: "emitActivate" },
        toggleSelect: "select",
        toTags: "tags",
        editTags: "tags",
        delete: "confirmingDelete",
      },
    },
    select: {
      on: {
        insert: { target: "insert", actions: "emitEnterInsert" },
        insertAt: { target: "insert", actions: "emitEnterInsert" },
        changed: { target: "insert", actions: "emitEnterInsert" },
        activate: { actions: "emitActivate" },
        toggleSelect: "normal",
        escape: "normal",
        delete: "confirmingDelete",
        edited: "normal",
        editTags: "tags",
      },
    },
    insert: {
      on: {
        leaveInsert: "normal",
        delete: "confirmingDelete",
        insertAt: { actions: "emitEnterInsert" },
        editTags: "tags",
      },
    },
    tags: {
      on: {
        fromTags: "normal",
        delete: "confirmingDelete",
        insertAt: { target: "insert", actions: "emitEnterInsert" },
      },
    },
    confirmingDelete: {
      on: {
        confirm: {
          target: "normal",
          actions: enqueueActions(({ enqueue }) => enqueue.emit({ type: "deleteIdea" })),
        },
        cancel: "normal",
      },
    },
  },
});
