import { describe, expect, it } from "vitest";
import { type Box, clampToView, move, neighbor, sidewaysGoal } from "./spatial";

// Two columns, 100px wide, 10px gap:
//   0 (0-50)     1 (0-120)
//   2 (60-200)   3 (130-160)
//                4 (170-300)
const box = (col: number, top: number, bottom: number): Box => ({
  left: col * 110,
  right: col * 110 + 100,
  top,
  bottom,
});
const boxes = [box(0, 0, 50), box(1, 0, 120), box(0, 60, 200), box(1, 130, 160), box(1, 170, 300)];

describe("spatial navigation", () => {
  it("moves down and up within a column", () => {
    expect(neighbor(boxes, 0, "down")).toBe(2);
    expect(neighbor(boxes, 1, "down")).toBe(3);
    expect(neighbor(boxes, 3, "down")).toBe(4);
    expect(neighbor(boxes, 2, "down")).toBeNull();
    expect(neighbor(boxes, 4, "up")).toBe(3);
    expect(neighbor(boxes, 0, "up")).toBeNull();
  });

  it("moves sideways to the card vertically closest to the current card's center", () => {
    expect(neighbor(boxes, 0, "right")).toBe(1);
    expect(neighbor(boxes, 2, "right")).toBe(3); // 3 spans 2's center (130)
    expect(neighbor(boxes, 0, "right")).toBe(1);
    expect(neighbor(boxes, 4, "left")).toBe(2);
    expect(neighbor(boxes, 1, "right")).toBeNull();
  });

  it("applies counts and stops at edges", () => {
    expect(move(boxes, 1, "down", 5)).toBe(4);
    expect(move(boxes, 0, "left", 3)).toBe(0);
  });
});

describe("counted sideways moves", () => {
  // Four columns. Column 1 has a short card on top and a tall one below, so stepping through
  // it one card at a time would drift downwards; a counted move must not.
  const col = (c: number, top: number, bottom: number): Box => ({
    left: c * 110,
    right: c * 110 + 100,
    top,
    bottom,
  });
  const grid = [
    col(0, 0, 400), // 0
    col(1, 0, 40), // 1
    col(1, 50, 900), // 2
    col(2, 0, 100), // 3
    col(2, 110, 500), // 4
    col(3, 0, 300), // 5
    col(3, 310, 600), // 6
  ];

  it("jumps straight to the column `count` away, level with the starting card", () => {
    expect(move(grid, 0, "right", 3)).toBe(5); // 5 spans 0's center (200)
    expect(move(grid, 0, "right", 2)).toBe(4); // so does 4
  });

  it("keeps the starting height even when it's far down", () => {
    const lower = [...grid, col(0, 410, 800)]; // 7, centered at 605
    expect(move(lower, 7, "right", 3)).toBe(6); // 6 ends at 600: the closest in the last column
    expect(move(lower, 7, "right", 2)).toBe(4); // 4 ends at 500: the closest in column 2
  });

  it("stops at the edge", () => {
    expect(move(grid, 3, "right", 9)).toBe(5);
    expect(move(grid, 3, "left", 9)).toBe(0);
    expect(move(grid, 0, "left", 2)).toBe(0);
  });
});

describe("sideways moves don't drift", () => {
  // Five columns of cards with unrelated heights (deterministic pseudo-random layout).
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const cards: Box[] = [];
  for (let c = 0; c < 5; c++) {
    let top = 0;
    for (let k = 0; k < 12; k++) {
      const h = 40 + Math.floor(rand() * 400);
      cards.push({ left: c * 110, right: c * 110 + 100, top, bottom: top + h });
      top += h + 16;
    }
  }

  it("aims for the closest card by vertical distance, not the one above", () => {
    const col = (c: number, top: number, bottom: number): Box => ({
      left: c * 110,
      right: c * 110 + 100,
      top,
      bottom,
    });
    // From a card centered at 250: the card below (starting at 260) is closer than the one above
    // (ending at 200), so it wins even though neither spans 250.
    const boxes = [col(0, 200, 300), col(1, 0, 200), col(1, 260, 400)];
    expect(move(boxes, 0, "right", 1)).toBe(2);
  });

  it("returns to the starting card after n right then n left, keeping the goal", () => {
    for (let from = 0; from < cards.length; from++) {
      const column = Math.floor(from / 12);
      for (let n = 1; n <= 4 - column; n++) {
        const goal = sidewaysGoal(cards, from);
        let at = from;
        for (let cycle = 0; cycle < 5; cycle++) {
          at = move(cards, move(cards, at, "right", n, goal), "left", n, goal);
        }
        expect(at, `from ${from}, ${n} columns`).toBe(from);
      }
    }
  });
});

describe("clampToView", () => {
  // Two columns of three 100px cards.
  const col = (left: number) =>
    [0, 110, 220].map((top) => ({ left, right: left + 90, top, bottom: top + 100 }));
  const boxes = [...col(0), ...col(100)];

  it("keeps a selection that is on screen", () => {
    expect(clampToView(boxes, 1, 50, 400)).toBe(1);
  });

  it("scrolled down past the selection: the topmost card that shows, same column", () => {
    expect(clampToView(boxes, 0, 150, 400)).toBe(1);
    expect(clampToView(boxes, 3, 230, 600)).toBe(5);
  });

  it("scrolled up past the selection: the bottommost card that shows", () => {
    expect(clampToView(boxes, 2, 0, 200)).toBe(1);
  });

  it("a sliver at the edge doesn't count as shown", () => {
    expect(clampToView(boxes, 0, 90, 400)).toBe(1);
  });

  it("falls back to another column, and stays put when nothing shows", () => {
    const uneven = [...col(0), { left: 100, right: 190, top: 0, bottom: 100 }];
    expect(clampToView(uneven, 3, 150, 400)).toBe(1);
    expect(clampToView(boxes, 0, 1000, 1400)).toBe(0);
  });
});
