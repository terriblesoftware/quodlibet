// Spatial navigation over laid-out cards: which card is "below", "left of", ... another.
export type Box = { left: number; top: number; right: number; bottom: number };
export type Direction = "up" | "down" | "left" | "right";

const overlapsX = (a: Box, b: Box) => a.left < b.right && a.right > b.left;
const centerY = (b: Box) => (b.top + b.bottom) / 2;

/** How far `b` is from the height `y`: 0 if it spans it. */
const distanceY = (b: Box, y: number) => (y < b.top ? b.top - y : y > b.bottom ? y - b.bottom : 0);
const EPS = 1;

/**
 * The card reached from `from` by moving one step in `dir`, or null at an edge.
 * Up/down stay in the same column (horizontal overlap) and pick the nearest card. Left/right
 * go to the nearest column and pick the card vertically closest to the current card's
 * center: a card spanning that height wins, else the one with the nearest edge.
 */
export function neighbor(boxes: readonly Box[], from: number, dir: Direction): number | null {
  const r = boxes[from];
  if (!r) return null;
  let best: number | null = null;
  let bestKey = Number.POSITIVE_INFINITY;
  let bestTie = Number.POSITIVE_INFINITY;

  boxes.forEach((c, i) => {
    if (i === from) return;
    let key: number;
    let tie = 0;
    switch (dir) {
      case "down":
        if (!overlapsX(r, c) || c.top < r.bottom - EPS) return;
        key = c.top;
        break;
      case "up":
        if (!overlapsX(r, c) || c.bottom > r.top + EPS) return;
        key = -c.bottom;
        break;
      case "right":
        if (c.left < r.right - EPS) return;
        key = Math.round(c.left);
        tie = distanceY(c, centerY(r));
        break;
      case "left":
        if (c.right > r.left + EPS) return;
        key = -Math.round(c.right);
        tie = distanceY(c, centerY(r));
        break;
    }
    if (key < bestKey || (key === bestKey && tie < bestTie)) {
      best = i;
      bestKey = key;
      bestTie = tie;
    }
  });
  return best;
}

/**
 * Moves `count` steps in `dir`, stopping at an edge.
 *
 * Up/down step card by card within the column. Left/right jump straight to the column
 * `count` columns away and pick the card there closest to height `goalY` (by default the
 * current card's center). Passing the same `goalY` across consecutive sideways moves keeps
 * them from drifting: `5l` then `5h` returns to the starting card, which contains it.
 */
export function move(
  boxes: readonly Box[],
  from: number,
  dir: Direction,
  count: number,
  goalY?: number,
): number {
  if (dir === "left" || dir === "right") return moveAcross(boxes, from, dir, count, goalY);
  let at = from;
  for (let i = 0; i < count; i++) {
    const next = neighbor(boxes, at, dir);
    if (next === null) break;
    at = next;
  }
  return at;
}

/** The height sideways moves from card `index` aim for, when no goal is being kept. */
export function sidewaysGoal(boxes: readonly Box[], index: number): number | undefined {
  const b = boxes[index];
  return b ? centerY(b) : undefined;
}

function moveAcross(
  boxes: readonly Box[],
  from: number,
  dir: "left" | "right",
  count: number,
  goalY?: number,
): number {
  const r = boxes[from];
  if (!r) return from;
  // Columns are the distinct left edges, left to right.
  const columns = [...new Set(boxes.map((b) => Math.round(b.left)))].sort((a, b) => a - b);
  const current = columns.indexOf(Math.round(r.left));
  const target = Math.max(
    0,
    Math.min(columns.length - 1, current + (dir === "right" ? count : -count)),
  );
  if (target === current) return from;
  const y = goalY ?? centerY(r);
  let best = from;
  let bestDist = Number.POSITIVE_INFINITY;
  boxes.forEach((c, i) => {
    if (Math.round(c.left) !== columns[target]) return;
    // Purely the vertical distance to the goal: no preference for cards above or below.
    const d = distanceY(c, y);
    if (d < bestDist) {
      best = i;
      bestDist = d;
    }
  });
  return best;
}

/** How much of an element must show for it to count as on screen. */
const MIN_VISIBLE_PX = 24;

function shown(b: Box, top: number, bottom: number): boolean {
  const overlap = Math.min(b.bottom, bottom) - Math.max(b.top, top);
  return overlap >= Math.min(MIN_VISIBLE_PX, b.bottom - b.top);
}

/**
 * After manual scrolling: the element to select so the selection stays on screen (the band
 * `top..bottom`, page coordinates). While the selected element shows, it stays selected.
 * Otherwise the nearest element that shows, in its column if that column has one: the
 * topmost when the selection went off the top, the bottommost when it went off the bottom.
 */
export function clampToView(
  boxes: readonly Box[],
  selected: number,
  top: number,
  bottom: number,
): number {
  const sel = boxes[selected];
  if (!sel || shown(sel, top, bottom)) return selected;
  const visible = boxes.map((b, i) => ({ b, i })).filter(({ b }) => shown(b, top, bottom));
  if (visible.length === 0) return selected;
  const column = visible.filter(({ b }) => Math.round(b.left) === Math.round(sel.left));
  const pool = column.length > 0 ? column : visible;
  // It went off the top when it starts above the band (it may still show a sliver).
  const wentUp = sel.top < top;
  let best = pool[0] as { b: Box; i: number };
  for (const c of pool) {
    if (wentUp ? c.b.top < best.b.top : c.b.bottom > best.b.bottom) best = c;
  }
  return best.i;
}
