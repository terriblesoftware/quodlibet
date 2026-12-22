// One file being captured into one or more blocks.
//
//   probing ─> editing ─submit(edit|null)─> rendering ─> uploading ─> creating ─> done
//      └──────── (plain files skip editing) ──────┘
//                  └─discard─> discarded            any step ─error─> failed ─retry─> that step
//
// Results of each step are kept in context, so a retry resumes where it failed (a failed
// block creation never re-uploads). Stopping the actor (discard, page leave) aborts the
// running step through its AbortSignal.
import { assign, fromPromise, setup } from "xstate";
import { errorMessage } from "../../api/client";
import type { BlockContent } from "../../api/types";
import type { Edit, Piece, Probe } from "./types";

type Step = "probing" | "rendering" | "uploading" | "creating";

export type CaptureContext = {
  file: File;
  probe: Probe | null;
  edit: Edit | null;
  pieces: Piece[] | null;
  contents: BlockContent[] | null;
  progress: number;
  failedAt: Step | null;
  error: string | null;
};

export type CaptureEvent =
  | { type: "submit"; edit: Edit | null }
  | { type: "discard" }
  | { type: "retry" }
  | { type: "progress"; fraction: number };

type ProgressSink = { send: (e: CaptureEvent) => void };

export const captureMachine = setup({
  types: {
    context: {} as CaptureContext,
    events: {} as CaptureEvent,
    input: {} as { file: File },
  },
  actors: {
    probe: fromPromise<Probe, { file: File }>(async () => {
      throw new Error("not provided");
    }),
    render: fromPromise<Piece[], { probe: Probe; edit: Edit | null; sink: ProgressSink }>(
      async () => {
        throw new Error("not provided");
      },
    ),
    upload: fromPromise<BlockContent[], { pieces: Piece[]; sink: ProgressSink }>(async () => {
      throw new Error("not provided");
    }),
    create: fromPromise<void, { contents: BlockContent[] }>(async () => {
      throw new Error("not provided");
    }),
  },
  actions: {
    fail: assign(({ event }, step: Step) => ({
      failedAt: step,
      error: errorMessage((event as { error?: unknown }).error),
    })),
  },
  guards: {
    failedAt: ({ context }, step: Step) => context.failedAt === step,
  },
}).createMachine({
  id: "capture",
  context: ({ input }) => ({
    file: input.file,
    probe: null,
    edit: null,
    pieces: null,
    contents: null,
    progress: 0,
    failedAt: null,
    error: null,
  }),
  initial: "probing",
  on: {
    progress: { actions: assign({ progress: ({ event }) => event.fraction }) },
    discard: ".discarded",
  },
  states: {
    probing: {
      invoke: {
        src: "probe",
        input: ({ context }) => ({ file: context.file }),
        onDone: [
          // Plain files have nothing to edit: straight on, unchanged.
          {
            guard: ({ event }) => event.output.kind === "file",
            target: "rendering",
            actions: assign({ probe: ({ event }) => event.output, edit: null }),
          },
          { target: "editing", actions: assign({ probe: ({ event }) => event.output }) },
        ],
        onError: { target: "failed", actions: { type: "fail", params: "probing" } },
      },
    },
    editing: {
      on: { submit: { target: "rendering", actions: assign({ edit: ({ event }) => event.edit }) } },
    },
    rendering: {
      entry: assign({ progress: 0, failedAt: null, error: null }),
      invoke: {
        src: "render",
        input: ({ context, self }) => ({
          probe: context.probe as Probe,
          edit: context.edit,
          sink: self,
        }),
        onDone: { target: "uploading", actions: assign({ pieces: ({ event }) => event.output }) },
        onError: { target: "failed", actions: { type: "fail", params: "rendering" } },
      },
    },
    uploading: {
      entry: assign({ progress: 0, failedAt: null, error: null }),
      invoke: {
        src: "upload",
        input: ({ context, self }) => ({ pieces: context.pieces as Piece[], sink: self }),
        onDone: { target: "creating", actions: assign({ contents: ({ event }) => event.output }) },
        onError: { target: "failed", actions: { type: "fail", params: "uploading" } },
      },
    },
    creating: {
      entry: assign({ failedAt: null, error: null }),
      invoke: {
        src: "create",
        input: ({ context }) => ({ contents: context.contents as BlockContent[] }),
        onDone: { target: "done" },
        onError: { target: "failed", actions: { type: "fail", params: "creating" } },
      },
    },
    failed: {
      on: {
        retry: [
          { guard: { type: "failedAt", params: "probing" }, target: "probing" },
          { guard: { type: "failedAt", params: "rendering" }, target: "rendering" },
          { guard: { type: "failedAt", params: "uploading" }, target: "uploading" },
          { guard: { type: "failedAt", params: "creating" }, target: "creating" },
        ],
      },
    },
    done: { type: "final" },
    discarded: { type: "final" },
  },
});
