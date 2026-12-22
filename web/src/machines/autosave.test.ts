import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActor, fromPromise } from "xstate";
import { ApiError } from "../api/client";
import { autosaveMachine, BACKOFF_MS, DEBOUNCE_MS } from "./autosave";

type Resolver = { resolve: () => void; reject: (e: unknown) => void };

function harness() {
  const calls: Resolver[] = [];
  const machine = autosaveMachine.provide({
    actors: {
      save: fromPromise(
        () =>
          new Promise<void>((resolve, reject) => {
            calls.push({ resolve, reject });
          }),
      ),
    },
  });
  const actor = createActor(machine).start();
  return { actor, calls, state: () => actor.getSnapshot().value };
}

const flushPromises = () => vi.advanceTimersByTimeAsync(0);

describe("autosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces edits into one save", async () => {
    const { actor, calls, state } = harness();
    actor.send({ type: "change" });
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 100);
    actor.send({ type: "change" });
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 100);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(state()).toBe("saving");
    calls[0]?.resolve();
    await flushPromises();
    expect(state()).toBe("saved");
    expect(calls).toHaveLength(1);
  });

  it("saves again when edited during a save", async () => {
    const { actor, calls, state } = harness();
    actor.send({ type: "change" });
    actor.send({ type: "flush" });
    actor.send({ type: "change" });
    calls[0]?.resolve();
    await flushPromises();
    expect(state()).toBe("pending");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(calls).toHaveLength(2);
  });

  it("retries after an error, and stops on a conflict", async () => {
    const { actor, calls, state } = harness();
    actor.send({ type: "change" });
    actor.send({ type: "flush" });
    calls[0]?.reject(new Error("offline"));
    await flushPromises();
    expect(state()).toBe("failed");
    expect(actor.getSnapshot().context.error).toBe("offline");
    await vi.advanceTimersByTimeAsync(BACKOFF_MS);
    expect(calls).toHaveLength(2);
    calls[1]?.reject(new ApiError(409, { code: "conflict", message: "changed elsewhere" }));
    await flushPromises();
    expect(state()).toBe("conflicted");
    actor.send({ type: "change" });
    expect(calls).toHaveLength(2);
  });

  it("doesn't repeat a refused save until the content changes", async () => {
    const { actor, calls, state } = harness();
    actor.send({ type: "change" });
    actor.send({ type: "flush" });
    calls[0]?.reject(new ApiError(422, { code: "invalid_input", message: "too long" }));
    await flushPromises();
    expect(state()).toBe("rejected");
    await vi.advanceTimersByTimeAsync(10 * BACKOFF_MS);
    expect(calls).toHaveLength(1);
    actor.send({ type: "change" });
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(calls).toHaveLength(2);
  });

  it("keeps retrying when the session ended: signing in again fixes it", async () => {
    const { actor, calls, state } = harness();
    actor.send({ type: "change" });
    actor.send({ type: "flush" });
    calls[0]?.reject(new ApiError(401, { code: "unauthenticated", message: "not signed in" }));
    await flushPromises();
    expect(state()).toBe("failed");
  });
});
