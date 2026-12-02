// placement.js — find empty room for a new shape.
// Boxes are {minX, minY, maxX, maxY} in world units; the "invisible box" of a
// joined object (see Graph.componentBounds).

const EPS = 1e-6;

/**
 * Where should a new shape of `size` {w, h} be centered so it doesn't overlap
 * any of the existing `boxes` and keeps at least `gap` of clear space from each?
 * Returns the free center closest to `preferred`.
 *
 * Why the search can be this short: slide a rectangle from the preferred spot
 * toward the nearest free place and it stops the instant it would bump into an
 * obstacle, i.e. when one of its edges touches a box (plus the gap). So the best
 * answer always has its x either equal to the preferred x or flush against some
 * box's left/right side, and likewise its y. That is only (2·boxes + 1)² candidate
 * positions to try, nearest first, instead of scanning the whole plane.
 */
export function findFreeCenter(boxes, size, preferred, gap) {
  const hw = size.w / 2;
  const hh = size.h / 2;

  // Two boxes clash unless they are separated by at least `gap` along some axis
  // (touching at exactly `gap` is fine).
  const clashes = (cx, cy) =>
    boxes.some(
      (b) =>
        cx + hw + gap > b.minX + EPS &&
        cx - hw - gap < b.maxX - EPS &&
        cy + hh + gap > b.minY + EPS &&
        cy - hh - gap < b.maxY - EPS
    );

  if (!clashes(preferred.x, preferred.y)) return { x: preferred.x, y: preferred.y };

  // Only generate candidates from the boxes nearest the preferred spot (a huge
  // canvas could have hundreds); every candidate is still checked against ALL boxes.
  const distTo = (b) => {
    const dx = Math.max(b.minX - preferred.x, 0, preferred.x - b.maxX);
    const dy = Math.max(b.minY - preferred.y, 0, preferred.y - b.maxY);
    return dx * dx + dy * dy;
  };
  const near = [...boxes].sort((a, b) => distTo(a) - distTo(b)).slice(0, 40);

  const xs = [preferred.x];
  const ys = [preferred.y];
  for (const b of near) {
    xs.push(b.maxX + gap + hw, b.minX - gap - hw); // just right of / just left of this box
    ys.push(b.maxY + gap + hh, b.minY - gap - hh); // just below / just above it
  }

  const candidates = [];
  for (const x of xs) {
    for (const y of ys) candidates.push({ x, y, d: Math.hypot(x - preferred.x, y - preferred.y) });
  }
  candidates.sort((a, b) => a.d - b.d);
  for (const c of candidates) {
    if (!clashes(c.x, c.y)) return { x: c.x, y: c.y };
  }

  // Can't happen in practice, but never fail: go right of everything.
  const rightmost = Math.max(...boxes.map((b) => b.maxX));
  return { x: rightmost + gap + hw, y: preferred.y };
}
