// Masonry layout: cards of any height in equal-width columns, each card placed in the
// currently shortest column (leftmost on ties). Pure, so it is easy to test and reason about.
//
// Stability: the position of card i depends only on the heights of cards 0..=i, so appending
// cards (loading the next page) never moves the ones already placed.

export type Columns = { count: number; width: number };

/** As many columns of at least `minWidth` as fit in `width`, sharing the leftover space. */
export function columnsFor(width: number, minWidth: number, gap: number): Columns {
  const count = Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
  return { count, width: Math.max(0, (width - gap * (count - 1)) / count) };
}

export type Placement = { column: number; x: number; y: number };
export type MasonryLayout = { placements: Placement[]; height: number };

/** Lays out cards with the given heights (unknown heights count as 0 until measured). */
export function masonry(
  heights: readonly (number | undefined)[],
  columns: Columns,
  gap: number,
): MasonryLayout {
  const bottoms = new Array<number>(columns.count).fill(0);
  const placements = heights.map((h) => {
    let column = 0;
    for (let c = 1; c < bottoms.length; c++) {
      if ((bottoms[c] ?? 0) < (bottoms[column] ?? 0)) column = c;
    }
    const y = bottoms[column] ?? 0;
    bottoms[column] = y + (h ?? 0) + gap;
    return { column, x: column * (columns.width + gap), y };
  });
  const height = Math.max(0, ...bottoms.map((b) => b - gap));
  return { placements, height };
}
