import { createRoot, createSignal } from "solid-js";
import { describe, expect, it } from "vitest";
import { useIdeaPages } from "./cursor";

/** A list of `total` numbers, in pages of 30. By default it only loads when asked to. */
function setup(total: number, failAt = Number.POSITIVE_INFINITY, idle = true) {
  return createRoot((dispose) => {
    const [pages, setPages] = createSignal<{ items: number[] }[]>([]);
    const [query, setQuery] = createSignal("");
    const loaded = () => pages().length * 30;
    const list = {
      get data() {
        return { pages: pages() };
      },
      get hasNextPage() {
        return loaded() < total;
      },
      error: null,
      isPending: false,
      isError: false,
      isFetching: false,
      isFetchingNextPage: false,
      get isFetchNextPageError() {
        return pages().length >= failAt;
      },
      isPlaceholderData: idle,
      fetchNextPage: async () => {
        if (pages().length >= failAt) return { isError: true };
        const from = loaded();
        const items = Array.from({ length: Math.min(30, total - from) }, (_, i) => from + i);
        setPages([...pages(), { items }]);
        return { isError: false };
      },
    };
    const view = { query, onQueryError: () => {}, onCommand: () => {} };
    return { ...useIdeaPages<number>(list, view), setQuery, dispose };
  });
}

describe("loading ideas", () => {
  it("gets all of them without being asked", async () => {
    const { items } = setup(100, Number.POSITIVE_INFINITY, false);
    await new Promise((r) => setTimeout(r));
    expect(items()).toHaveLength(100);
  });

  it("doesn't keep trying when that fails", async () => {
    const { items } = setup(100, 2, false);
    await new Promise((r) => setTimeout(r));
    expect(items()).toHaveLength(60);
  });
});

describe("loading ideas for a jump", () => {
  it("loads as far as needed", async () => {
    const { items, loadUntil } = setup(100);
    expect(await loadUntil(40)).toBe(true);
    expect(items()).toHaveLength(60);
    expect(await loadUntil(Number.POSITIVE_INFINITY)).toBe(true);
    expect(items()).toHaveLength(100);
  });

  it("goes as far as it can when loading fails", async () => {
    const { items, loadUntil } = setup(100, 2);
    expect(await loadUntil(Number.POSITIVE_INFINITY)).toBe(true);
    expect(items()).toHaveLength(60);
  });

  it("gives up when it is replaced, the filter changes, or the view is gone", async () => {
    const all = Number.POSITIVE_INFINITY;
    const a = setup(100);
    const first = a.loadUntil(all);
    expect(await a.loadUntil(all)).toBe(true);
    expect(await first).toBe(false);

    const b = setup(100);
    const filtered = b.loadUntil(all);
    b.setQuery("melody");
    expect(await filtered).toBe(false);

    const c = setup(100);
    const gone = c.loadUntil(all);
    c.dispose();
    expect(await gone).toBe(false);
  });
});
