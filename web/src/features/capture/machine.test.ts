import { describe, expect, it } from "vitest";
import { createActor, fromPromise, waitFor } from "xstate";
import type { BlobHash, BlockContent } from "../../api/types";
import { captureMachine } from "./machine";
import { audioSegments, type Piece, type Probe } from "./types";

const file = new File(["x"], "a.png", { type: "image/png" });
const probe = { kind: "image", file, width: 1, height: 1 } as unknown as Probe;
const piece: Piece = {
  kind: "image",
  blob: file,
  mime: "image/png",
  width: 1,
  height: 1,
  thumb: null,
};
const content = (n: number): BlockContent => ({
  kind: "image",
  blob: `${n}`.padStart(64, "0") as BlobHash,
  width: 1,
  height: 1,
});

function harness(opts: { failUploadOnce?: boolean; failCreateOnce?: boolean }) {
  let uploads = 0;
  let failedCreate = false;
  const created: BlockContent[] = [];
  const machine = captureMachine.provide({
    actors: {
      probe: fromPromise(async () => probe),
      render: fromPromise(async () => [piece, piece, piece]),
      upload: fromPromise(async () => {
        uploads++;
        if (opts.failUploadOnce && uploads === 1) throw new Error("network down");
        return [content(1), content(2), content(3)];
      }),
      create: fromPromise(async ({ input }) => {
        if (opts.failCreateOnce && !failedCreate) {
          failedCreate = true;
          throw new Error("conflict");
        }
        created.push(...input.contents);
      }),
    },
  });
  const actor = createActor(machine, { input: { file } }).start();
  return { actor, created, uploads: () => uploads };
}

describe("capture machine", () => {
  it("runs the whole pipeline", async () => {
    const { actor, created } = harness({});
    await waitFor(actor, (s) => s.matches("editing"));
    actor.send({ type: "submit", edit: null });
    await waitFor(actor, (s) => s.status === "done");
    expect(actor.getSnapshot().value).toBe("done");
    expect(created).toHaveLength(3);
  });

  it("retries a failed upload", async () => {
    const { actor, uploads } = harness({ failUploadOnce: true });
    await waitFor(actor, (s) => s.matches("editing"));
    actor.send({ type: "submit", edit: null });
    await waitFor(actor, (s) => s.matches("failed"));
    expect(actor.getSnapshot().context.error).toBe("network down");
    actor.send({ type: "retry" });
    await waitFor(actor, (s) => s.status === "done");
    expect(uploads()).toBe(2);
  });

  it("retries a failed creation without re-uploading", async () => {
    const { actor, created, uploads } = harness({ failCreateOnce: true });
    await waitFor(actor, (s) => s.matches("editing"));
    actor.send({ type: "submit", edit: null });
    await waitFor(actor, (s) => s.matches("failed"));
    expect(actor.getSnapshot().context.failedAt).toBe("creating");
    actor.send({ type: "retry" });
    await waitFor(actor, (s) => s.status === "done");
    expect(created.map((c) => (c.kind === "image" ? c.blob : "")).map((b) => Number(b))).toEqual([
      1, 2, 3,
    ]);
    expect(uploads()).toBe(1);
  });

  it("can be discarded", async () => {
    const { actor } = harness({});
    await waitFor(actor, (s) => s.matches("editing"));
    actor.send({ type: "discard" });
    expect(actor.getSnapshot().value).toBe("discarded");
  });
});

describe("audio segments", () => {
  it("splits the kept range at sorted, deduplicated, in-range points", () => {
    expect(
      audioSegments({ kind: "audio", start: 100, end: 1000, splits: [500, 50, 500, 2000, 300] }),
    ).toEqual([
      [100, 300],
      [300, 500],
      [500, 1000],
    ]);
    expect(audioSegments({ kind: "audio", start: 0, end: 10, splits: [] })).toEqual([[0, 10]]);
  });
});

describe("plain files", () => {
  it("skip editing and go straight to upload", async () => {
    const doc = new File(["notes"], "notes.txt", { type: "text/plain" });
    const steps: string[] = [];
    const machine = captureMachine.provide({
      actors: {
        probe: fromPromise(async (): Promise<Probe> => ({ kind: "file", file: doc })),
        render: fromPromise(async ({ input }) => {
          steps.push(`render edit=${input.edit}`);
          return [
            { kind: "file" as const, blob: doc, name: "notes.txt", mime: "text/plain", size: 5 },
          ];
        }),
        upload: fromPromise(async () => [content(1)]),
        create: fromPromise(async () => {}),
      },
    });
    const actor = createActor(machine, { input: { file: doc } }).start();
    await waitFor(actor, (s) => s.status === "done");
    expect(actor.getSnapshot().value).toBe("done");
    expect(steps).toEqual(["render edit=null"]);
  });
});
