// Autosave for one idea's content.
//
//   saved ─change─> pending ─(quiet for DEBOUNCE)─> saving ─ok─> saved
//                     ▲  └────────flush────────────┘   │ │
//                     └──── changed while saving ──────┘ ├─conflict─> conflicted (stop)
//                                                        ├─error──> failed ─(BACKOFF)/flush─> saving
//                                                        └─refused─> rejected ─change─> pending
//
// The machine owns no document: `save` (provided by the component) snapshots the current
// editor content when invoked. `version` counts edits, so an edit made during a save is never
// mistaken for saved.
import { assign, fromPromise, setup } from "xstate";
import { ApiError, errorMessage } from "../api/client";

export const DEBOUNCE_MS = 800;
export const BACKOFF_MS = 3000;

export type AutosaveEvent = { type: "change" } | { type: "flush" };

type Ctx = { version: number; savingVersion: number; error: string | null };

export const autosaveMachine = setup({
  types: { context: {} as Ctx, events: {} as AutosaveEvent },
  actors: {
    save: fromPromise<void>(async () => {
      throw new Error("not provided");
    }),
  },
  delays: { debounce: DEBOUNCE_MS, backoff: BACKOFF_MS },
  guards: {
    changedSinceSave: ({ context }) => context.version > context.savingVersion,
    isConflict: ({ event }) => {
      const error = (event as { error?: unknown }).error;
      return error instanceof ApiError && error.is("conflict");
    },
    isPermanent: ({ event }) => {
      const error = (event as { error?: unknown }).error;
      return error instanceof ApiError && error.permanent;
    },
  },
  actions: {
    bump: assign({ version: ({ context }) => context.version + 1 }),
    keepError: assign({
      error: ({ event }) => errorMessage((event as { error?: unknown }).error),
    }),
  },
}).createMachine({
  id: "autosave",
  context: { version: 0, savingVersion: 0, error: null },
  initial: "saved",
  states: {
    saved: { on: { change: { target: "pending", actions: "bump" } } },
    pending: {
      on: {
        // Re-entering restarts the debounce timer.
        change: { target: "pending", reenter: true, actions: "bump" },
        flush: "saving",
      },
      after: { debounce: "saving" },
    },
    saving: {
      entry: assign({ savingVersion: ({ context }) => context.version }),
      on: { change: { actions: "bump" } },
      invoke: {
        src: "save",
        onDone: [
          { guard: "changedSinceSave", target: "pending", actions: assign({ error: null }) },
          { target: "saved", actions: assign({ error: null }) },
        ],
        onError: [
          { guard: "isConflict", target: "conflicted", actions: "keepError" },
          { guard: "isPermanent", target: "rejected", actions: "keepError" },
          { target: "failed", actions: "keepError" },
        ],
      },
    },
    failed: {
      on: { change: { actions: "bump" }, flush: "saving" },
      after: { backoff: "saving" },
    },
    // The server won't take this content (too long, say): sending it again is pointless until
    // it changes.
    rejected: {
      on: { change: { target: "pending", actions: "bump" }, flush: "saving" },
    },
    // Another tab or device changed the idea. Saving stops; the page offers what to do.
    conflicted: { type: "final" },
  },
});
