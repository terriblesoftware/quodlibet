import { QueryClient } from "@tanstack/solid-query";
import { describe, expect, it } from "vitest";
import { cachedIdea, keys, settleContent, settleIdea } from "./queries";
import type { Idea, IdeaId, VaultId } from "./types";

const vault = "00000000000000000000000000" as VaultId;
const idea = (n: number, rev = 0): Idea => ({
  id: `0000000000000000000000000${n}` as IdeaId,
  tags: [],
  layout: { kind: "sequence", order: [] },
  blocks: [],
  rev,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

describe("saving content", () => {
  const board = [...keys.boards(vault), ""];
  const setup = () => {
    const qc = new QueryClient();
    qc.setQueryData(board, { pages: [{ items: [idea(2), idea(1)] }], pageParams: [null] });
    return { qc, state: () => qc.getQueryState<{ pages: { items: Idea[] }[] }>(board) };
  };

  it("updates the idea on the board without reloading the board", () => {
    const { qc, state } = setup();
    settleContent(qc, vault, idea(1, 5));
    expect(state()?.data?.pages[0]?.items.map((i) => i.rev)).toEqual([0, 5]);
    expect(state()?.isInvalidated).toBe(false);
  });

  it("refreshes a board that doesn't have the idea yet", () => {
    const { qc, state } = setup();
    settleContent(qc, vault, idea(3));
    expect(state()?.isInvalidated).toBe(true);
  });

  it("doesn't cancel a refresh that was already due", () => {
    const { qc, state } = setup();
    void qc.invalidateQueries({ queryKey: board });
    settleContent(qc, vault, idea(1, 5));
    expect(state()?.isInvalidated).toBe(true);
  });
});

describe("the copy of an idea that is already here", () => {
  it("is the latest one, wherever it is", () => {
    const qc = new QueryClient();
    expect(cachedIdea(qc, vault, idea(1).id)).toBeNull();
    qc.setQueryData(keys.idea(vault, idea(1).id), idea(1, 2));
    expect(cachedIdea(qc, vault, idea(1).id)?.rev).toBe(2);
    const board = (item: Idea) => ({ pages: [{ items: [idea(2), item] }], pageParams: [null] });
    qc.setQueryData([...keys.boards(vault), ""], board(idea(1, 3)));
    qc.setQueryData([...keys.boards(vault), "old"], board(idea(1, 1)));
    expect(cachedIdea(qc, vault, idea(1).id)?.rev).toBe(3);
    // Changing tags doesn't change `rev`.
    const tagged = { ...idea(1, 3), updated_at: "2026-01-02T00:00:00Z" };
    qc.setQueryData(keys.idea(vault, idea(1).id), tagged);
    expect(cachedIdea(qc, vault, idea(1).id)).toEqual(tagged);
  });
});

describe("lists follow changes at once", () => {
  const ids = (qc: QueryClient, q: string) =>
    qc
      .getQueryData<{ pages: { items: Idea[] }[] }>([...keys.boards(vault), q])
      ?.pages.map((p) => p.items.map((i) => Number(i.id.at(-1))));
  const setup = (next: IdeaId | null) => {
    const qc = new QueryClient();
    const pages = [
      { items: [idea(8), idea(6)], next_cursor: idea(6).id },
      { items: [idea(4), idea(2)], next_cursor: next },
    ];
    for (const q of ["", "melody"]) {
      qc.setQueryData([...keys.boards(vault), q], { pages, pageParams: [null, idea(6).id] });
    }
    return qc;
  };

  it("adds an idea where it belongs, unless there is a filter", () => {
    const qc = setup(null);
    for (const n of [9, 5, 1]) settleIdea(qc, vault, idea(n));
    expect(ids(qc, "")).toEqual([
      [9, 8, 6],
      [5, 4, 2, 1],
    ]);
    expect(ids(qc, "melody")).toEqual([
      [8, 6],
      [4, 2],
    ]);
  });

  it("leaves out an idea older than what is loaded", () => {
    const qc = setup(idea(2).id);
    settleIdea(qc, vault, idea(1));
    expect(ids(qc, "")?.[1]).toEqual([4, 2]);
  });
});
