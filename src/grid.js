// grid.js — the dot grid's spacing rule, shared by the renderer (which draws the
// dots) and "Snap to grid" (which moves nodes onto them). One function decides
// the spacing, so the dots you see are exactly the dots nodes snap to.

import { theme } from './theme.js';

/**
 * World-space distance between dots at the given zoom. The base spacing is
 * doubled or halved until dots are between minSpacingPx and 2×minSpacingPx apart
 * ON SCREEN: zoom out and they thin out instead of turning into a gray haze,
 * zoom in and they fill in instead of vanishing.
 */
export function gridSpacing(scale) {
  const g = theme.grid;
  let s = g.baseSpacing;
  while (s * scale < g.minSpacingPx) s *= 2;
  while (s * scale >= g.minSpacingPx * 2) s /= 2;
  return s;
}

/**
 * The spacing of the snap lattice: the visible dots plus the invisible points
 * between them (see snapNodesToGrid). Anything that "locks to the grid" uses this.
 */
export function latticeSpacing(view) {
  return gridSpacing(view.scale) / theme.grid.snapDivisions;
}

/** The nearest lattice point to the world point p. */
export function snapPoint(p, view) {
  const h = latticeSpacing(view);
  return { x: Math.round(p.x / h) * h + 0, y: Math.round(p.y / h) * h + 0 }; // "+ 0" turns -0 into 0
}

const AXIS_TOL = 0.5; // a node this close to a shape's center line counts as sitting ON it
const TIE_EPS = 0.05; // two lattice points this close to equally far away count as a tie

/**
 * Nearest multiple of h to v. When v is exactly between two (a tie), take the one
 * FARTHER from `axis`, so mirror-image positions on either side of the axis always
 * make mirror-image choices (round-half-up would send both the same way).
 */
function snapCoord(v, axis, h) {
  const lo = Math.floor(v / h) * h;
  const hi = lo + h;
  const toLo = v - lo;
  const toHi = hi - v;
  if (Math.abs(toLo - toHi) < TIE_EPS) return Math.abs(lo - axis) > Math.abs(hi - axis) ? lo : hi;
  return toLo < toHi ? lo : hi;
}

/**
 * Where to put a shape's center line. It must lie on a multiple of h/2 for the
 * snap lattice to be mirror-symmetric about it (lattice points then come in
 * mirror pairs). But a node sitting exactly ON the line would be forced to one
 * side if the line fell between lattice points, so in that case use multiples of h.
 */
function pickAxis(center, nodeOnAxis, h) {
  const step = nodeOnAxis ? h : h / 2;
  return Math.round(center / step) * step;
}

/**
 * Snap every node to the snap lattice, keeping shapes symmetric.
 *
 * THE LATTICE is finer than the dots you see: spacing h = dotSpacing /
 * theme.grid.snapDivisions. With the default of 2 it holds every visible dot PLUS
 * invisible points halfway between them (and at the center of each square), so a
 * node that sits between two dots can stay between two dots.
 *
 * WHY THAT ALONE IS NOT ENOUGH. Take a mirror-symmetric shape such as a complete
 * graph. Its left and right halves are mirror images, but each node rounds on its
 * own, and rounding is only mirror-symmetric if the shape's center line happens
 * to sit at the right spot relative to the lattice. Where you placed the shape
 * is arbitrary, so usually it doesn't, and one half rounds differently.
 *
 * SO each joined object (connected component) is handled as a unit:
 *   1. find its center lines (the middle of the box around its node centers);
 *   2. shift the whole shape, rigidly, so those lines sit on the lattice (at
 *      most h/4 per axis; a rigid shift changes no shape);
 *   3. snap each node, with ties broken away from the center line (see snapCoord).
 * The result keeps mirror symmetry about both center lines. (A rotational symmetry
 * like a pentagon's 5-fold one can't survive any square lattice, but its left-right
 * mirror symmetry does.)
 *
 * Two nodes can still want the same lattice point (nodes closer together than the
 * lattice spacing). Stacking them would hide one, so each takes the nearest FREE
 * point; the node already closest to a point chooses first.
 */
export function snapNodesToGrid(graph, view) {
  const h = latticeSpacing(view);

  const items = [];
  for (const comp of graph.components()) {
    const xs = comp.map((n) => n.x);
    const ys = comp.map((n) => n.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
    const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const ax = pickAxis(cx, xs.some((x) => Math.abs(x - cx) <= AXIS_TOL), h);
    const ay = pickAxis(cy, ys.some((y) => Math.abs(y - cy) <= AXIS_TOL), h);
    const dx = ax - cx;
    const dy = ay - cy;

    for (const n of comp) {
      const gx = snapCoord(n.x + dx, ax, h);
      const gy = snapCoord(n.y + dy, ay, h);
      items.push({ n, i: Math.round(gx / h), j: Math.round(gy / h), d: Math.hypot(n.x - gx, n.y - gy) });
    }
  }
  items.sort((a, b) => a.d - b.d); // Array.sort is stable, so ties keep creation order

  const taken = new Set();
  const key = (i, j) => `${i},${j}`;
  const SEARCH = 6; // look this many lattice steps out for a free point
  const updates = [];

  for (const { n, i, j } of items) {
    let best = { i, j };
    if (taken.has(key(i, j))) {
      best = null;
      let bestD = Infinity;
      for (let di = -SEARCH; di <= SEARCH; di++) {
        for (let dj = -SEARCH; dj <= SEARCH; dj++) {
          if (taken.has(key(i + di, j + dj))) continue;
          const d = Math.hypot(n.x - (i + di) * h, n.y - (j + dj) * h);
          if (d < bestD) {
            bestD = d;
            best = { i: i + di, j: j + dj };
          }
        }
      }
      if (!best) best = { i, j }; // every nearby point is taken: stack rather than fail
    }
    taken.add(key(best.i, best.j));
    // "+ 0" turns a possible -0 into 0.
    updates.push({ id: n.id, x: best.i * h + 0, y: best.j * h + 0 });
  }

  graph.moveNodes(updates);
}
