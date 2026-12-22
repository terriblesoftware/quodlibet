import { describe, expect, it } from "vitest";
import { BINDINGS, type Context } from "./bindings";
import { IDLE, type SeqState, step } from "./sequence";

const browse = [...BINDINGS.browse, ...BINDINGS.global];

function run(keys: string[], bindings = browse) {
  let state: SeqState = IDLE;
  const fired: { command: string; count: number }[] = [];
  for (const k of keys) {
    const r = step(state, k, bindings);
    state = r.state;
    if (r.fire) fired.push(r.fire);
  }
  return { state, fired };
}

describe("key sequences", () => {
  it("fires single keys with count 1", () => {
    expect(run(["j"]).fired).toEqual([{ command: "cursor.down", count: 1 }]);
  });

  it("applies count prefixes", () => {
    expect(run(["1", "2", "j"]).fired).toEqual([{ command: "cursor.down", count: 12 }]);
    expect(run(["1", "0", "k"]).fired).toEqual([{ command: "cursor.up", count: 10 }]);
  });

  it("resolves multi-key sequences", () => {
    expect(run(["g", "g"]).fired).toEqual([{ command: "cursor.first", count: 1 }]);
    expect(run(["g", "e"]).fired).toEqual([{ command: "cursor.last", count: 1 }]);
    expect(run(["d", "d"]).fired).toEqual([{ command: "idea.delete", count: 1 }]);
    expect(run(["g"]).fired).toEqual([]);
    expect(run(["g"]).state.pending).toEqual(["g"]);
  });

  it("retries the key alone after a dead-end sequence", () => {
    expect(run(["g", "j"]).fired).toEqual([{ command: "cursor.down", count: 1 }]);
  });

  it("escape clears a pending sequence and count", () => {
    const r = run(["3", "g", "Escape"]);
    expect(r.fired).toEqual([]);
    expect(r.state).toEqual(IDLE);
  });

  it("does not consume unbound keys", () => {
    expect(step(IDLE, "x", browse).consumed).toBe(false);
    expect(step(IDLE, "0", browse).consumed).toBe(false);
  });

  it("caps counts", () => {
    expect(run(["9", "9", "9", "9", "9", "j"]).fired[0]?.count).toBe(9999);
  });
});

describe("binding table", () => {
  const contexts = Object.keys(BINDINGS) as Context[];

  it.each(contexts)("%s bindings are prefix-free (including global)", (ctx) => {
    const all = ctx === "global" ? BINDINGS.global : [...BINDINGS[ctx], ...BINDINGS.global];
    for (const a of all) {
      for (const b of all) {
        if (a === b) continue;
        const isPrefix = a.keys.length <= b.keys.length && a.keys.every((k, i) => b.keys[i] === k);
        expect(isPrefix, `${a.keys.join("")} is a prefix of ${b.keys.join("")}`).toBe(false);
      }
    }
  });

  it("does not bind digits that would clash with counts", () => {
    for (const ctx of contexts) {
      for (const b of BINDINGS[ctx]) expect(b.keys[0]).not.toMatch(/^[1-9]$/);
    }
  });
});
