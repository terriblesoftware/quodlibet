import { describe, expect, it } from "vitest";
import { columnsFor, masonry } from "./masonry";

describe("columnsFor", () => {
  it("fits as many minimum-width columns as possible and shares the rest", () => {
    expect(columnsFor(1000, 300, 20)).toEqual({ count: 3, width: (1000 - 40) / 3 });
    expect(columnsFor(250, 300, 20)).toEqual({ count: 1, width: 250 });
  });
});

describe("masonry", () => {
  const cols = { count: 3, width: 100 };

  it("fills the shortest column, leftmost on ties", () => {
    const { placements, height } = masonry([300, 100, 100, 50, 50, 50], cols, 10);
    expect(placements.map((p) => p.column)).toEqual([0, 1, 2, 1, 2, 1]);
    expect(placements.map((p) => p.y)).toEqual([0, 0, 0, 110, 110, 170]);
    expect(placements[1]?.x).toBe(110);
    expect(height).toBe(300);
  });

  it("packs very uneven cards without leaving holes in short columns", () => {
    // A huge card must not hold back the other columns.
    const { placements } = masonry([2000, 100, 100, 100, 100], cols, 0);
    expect(placements.slice(1).map((p) => p.column)).toEqual([1, 2, 1, 2]);
    expect(placements.slice(1).every((p) => p.y < 2000)).toBe(true);
  });

  it("never moves already placed cards when more are appended", () => {
    const heights = [120, 340, 80, 500, 60, 220, 90];
    const before = masonry(heights.slice(0, 4), cols, 16).placements;
    const after = masonry(heights, cols, 16).placements;
    expect(after.slice(0, 4)).toEqual(before);
  });

  it("treats unmeasured cards as empty", () => {
    expect(masonry([undefined, 10], cols, 16).placements.map((p) => p.column)).toEqual([0, 1]);
    expect(masonry([], cols, 16).height).toBe(0);
  });
});
