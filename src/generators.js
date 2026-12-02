// generators.js — build standard graphs. These ADD to whatever is on the canvas
// (nothing is cleared) and return the ids of the nodes they created.
//
// Each generator works in two steps:
//   1. a LAYOUT: node positions around the origin, and the shape's size;
//   2. PLACEMENT: pick where on the canvas it goes. The shape gets an invisible
//      box, and the spot chosen is the free one nearest `preferred` that keeps
//      GAP of clear space from the invisible box of every joined object already
//      there. That is what stops graphs added back to back from stacking.

import { findFreeCenter } from './placement.js';

/** Largest n (or m, or n) the dialogs accept. K40 already has 780 edges. */
export const MAX_GENERATED = 40;

/** Clear space kept between a new shape and the shapes already on the canvas. */
export const GAP = 50;

/**
 * Layout of the complete graph on n vertices: a regular n-gon. Intuition: on a
 * circle no three vertices are collinear, so no edge ever passes through a third
 * vertex, and by symmetry every vertex looks the same. The circle's radius R is
 * the larger of 90 and what is needed to keep neighbouring circles about 3.2
 * radii apart: the chord between neighbours is 2·R·sin(π/n), so
 * R = spacing / (2·sin(π/n)).
 */
function completeLayout(n, r) {
  const R = Math.max(90, (3.2 * r) / (2 * Math.sin(Math.PI / Math.max(n, 2))));
  return Array.from({ length: n }, (_, k) => {
    if (n === 1) return { x: 0, y: 0 };
    const angle = -Math.PI / 2 + (2 * Math.PI * k) / n; // start at the top, go clockwise
    return { x: R * Math.cos(angle), y: R * Math.sin(angle) };
  });
}

/**
 * Layout of the complete bipartite graph: m vertices in a left column then n in a
 * right column, each column centered on the same horizontal line.
 */
function bipartiteLayout(m, n, r) {
  const gap = 220; // distance between the two columns
  const step = Math.max(60, 3.2 * r); // vertical distance between neighbours in a column
  const column = (count, x) =>
    Array.from({ length: count }, (_, k) => ({ x, y: (k - (count - 1) / 2) * step }));
  return [...column(m, -gap / 2), ...column(n, gap / 2)];
}

/**
 * Move a layout (positions around the origin) to a free spot on the canvas.
 * Returns the final positions.
 */
function place(graph, points, preferred) {
  const r = graph.defaults.node.radius;
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of points) {
    b.minX = Math.min(b.minX, p.x - r);
    b.maxX = Math.max(b.maxX, p.x + r);
    b.minY = Math.min(b.minY, p.y - r);
    b.maxY = Math.max(b.maxY, p.y + r);
  }
  const size = { w: b.maxX - b.minX, h: b.maxY - b.minY };
  const boxCenter = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };

  // The boxes must be measured BEFORE the new nodes are added.
  const free = findFreeCenter(graph.componentBounds(), size, preferred, GAP);
  return points.map((p) => ({ x: free.x + p.x - boxCenter.x, y: free.y + p.y - boxCenter.y }));
}

/**
 * Cycle on n vertices: the same regular n-gon, with each vertex joined only to
 * the next one around, and the last back to the first (n edges). The small cases
 * are the multigraph ones: n = 1 is one vertex with a loop, n = 2 is two vertices
 * joined by two parallel edges.
 */
export function addCycle(graph, n, preferred) {
  const spots = place(graph, completeLayout(n, graph.defaults.node.radius), preferred);
  const ids = [];
  graph.batch(() => {
    for (const p of spots) ids.push(graph.addNode(p.x, p.y).id);
    for (let i = 0; i < n; i++) graph.addEdge(ids[i], ids[(i + 1) % n]);
  });
  return ids;
}

/** Complete graph: every pair of the n vertices joined (nC2 edges). */
export function addCompleteGraph(graph, n, preferred) {
  const spots = place(graph, completeLayout(n, graph.defaults.node.radius), preferred);
  const ids = [];
  graph.batch(() => {
    for (const p of spots) ids.push(graph.addNode(p.x, p.y).id);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) graph.addEdge(ids[i], ids[j]);
    }
  });
  return ids;
}

/**
 * Complete bipartite graph: m vertices on the left, n on the right, and every
 * left vertex joined to every right vertex (m·n edges, none within a side).
 */
export function addCompleteBipartite(graph, m, n, preferred) {
  const spots = place(graph, bipartiteLayout(m, n, graph.defaults.node.radius), preferred);
  const ids = [];
  graph.batch(() => {
    for (const p of spots) ids.push(graph.addNode(p.x, p.y).id);
    const left = ids.slice(0, m);
    const right = ids.slice(m);
    for (const a of left) for (const b of right) graph.addEdge(a, b);
  });
  return ids;
}
