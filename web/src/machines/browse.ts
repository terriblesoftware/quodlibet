// The browse page: a cursor over the (paginated) idea list, plus a delete confirmation.
// Side effects (navigation, focusing the search box, deleting) are *emitted* and performed
// by the component, so the machine stays pure and testable.
import { assign, enqueueActions, setup } from "xstate";
import type { IdeaId } from "../api/types";
import { type CursorCommand, clampIndex, moveCursor } from "./list-cursor";

export type BrowseEvent =
  | { type: "items"; ids: readonly IdeaId[] }
  | { type: "cursor"; command: CursorCommand; count: number }
  | { type: "select"; index: number }
  | { type: "open" }
  | { type: "delete" }
  | { type: "confirm" }
  | { type: "cancel" };

export type BrowseEmitted =
  | { type: "open"; id: IdeaId }
  | { type: "delete"; id: IdeaId }
  /** The cursor reached the end of the loaded items; load more if possible. */
  | { type: "nearEnd" };

/** How many items a "page" is, for Ctrl-d and Ctrl-u. */
export const PAGE = 20;
export const NEAR_END = 5;

export const browseMachine = setup({
  types: {
    context: {} as { ids: readonly IdeaId[]; selected: number; pendingDelete: IdeaId | null },
    events: {} as BrowseEvent,
    emitted: {} as BrowseEmitted,
  },
  guards: {
    hasSelection: ({ context }) => context.ids[context.selected] !== undefined,
  },
}).createMachine({
  id: "browse",
  context: { ids: [], selected: 0, pendingDelete: null },
  on: {
    // The list can change under us (refetch, filter). Keep the cursor on the same idea when
    // it is still there, otherwise clamp.
    items: {
      actions: assign(({ context, event }) => {
        const current = context.ids[context.selected];
        const kept = current === undefined ? -1 : event.ids.indexOf(current);
        return {
          ids: event.ids,
          selected: kept >= 0 ? kept : clampIndex(context.selected, event.ids.length),
        };
      }),
    },
  },
  initial: "idle",
  states: {
    idle: {
      on: {
        cursor: {
          actions: enqueueActions(({ context, event, enqueue }) => {
            const selected = moveCursor(
              context.selected,
              context.ids.length,
              event.command,
              event.count,
              PAGE,
            );
            enqueue.assign({ selected });
            if (selected >= context.ids.length - NEAR_END) enqueue.emit({ type: "nearEnd" });
          }),
        },
        select: {
          actions: enqueueActions(({ context, event, enqueue }) => {
            const selected = clampIndex(event.index, context.ids.length);
            enqueue.assign({ selected });
            if (selected >= context.ids.length - NEAR_END) enqueue.emit({ type: "nearEnd" });
          }),
        },

        open: {
          actions: enqueueActions(({ context, enqueue }) => {
            const id = context.ids[context.selected];
            if (id !== undefined) enqueue.emit({ type: "open", id });
          }),
        },
        delete: {
          guard: "hasSelection",
          target: "confirmingDelete",
          actions: assign({
            pendingDelete: ({ context }) => context.ids[context.selected] ?? null,
          }),
        },
      },
    },
    confirmingDelete: {
      on: {
        confirm: {
          target: "idle",
          actions: enqueueActions(({ context, enqueue }) => {
            if (context.pendingDelete !== null)
              enqueue.emit({ type: "delete", id: context.pendingDelete });
            enqueue.assign({ pendingDelete: null });
          }),
        },
        cancel: { target: "idle", actions: assign({ pendingDelete: null }) },
      },
    },
  },
});
