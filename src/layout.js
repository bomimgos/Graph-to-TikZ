// layout.js — the Beautify button's brain: look at what the graph IS and redraw it
// the way a textbook would. Each connected piece is classified and laid out on its
// own, then the pieces are lined up left to right (keeping their old left-to-right
// order, so the drawing stays recognizable) and the whole arrangement is centered
// where the drawing's middle used to be.
//
// Classification, first match wins:
//   single vertex → stays a point
//   path          → a straight horizontal line, in path order
//   tree          → levels: the tree's center on top, children in rows below.
//                   Intuition: rooting at the CENTER (the middle of a longest path)
//                   makes the deepest branch as shallow as possible, so the picture
//                   is as wide-and-short as a rooting can make it.
//   cycle         → a regular polygon, in cycle order
//   bipartite     → two columns (the same shape the K_{m,n} generator draws),
//                   each column reordered a few rounds by the average position of
//                   its neighbours ("barycenter" passes), which unweaves crossings
//   regular/dense → a regular polygon. Intuition: on a circle no three vertices are
//                   collinear and every vertex looks the same, which is exactly the
//                   symmetry a regular or dense graph has. Numeric labels go in
//                   label order (that shows circulant structure); otherwise vertices
//                   keep their current order around the middle.
//   anything else → a spring layout: edges pull like springs toward an ideal length,
//                   all pairs push apart, and the moves shrink over time so it
//                   settles. Started from the CURRENT positions, so the result is
//                   deterministic and resembles what the user had.
//
// All length constants follow the generators (generators.js): node spacing ~3.2
// radii, bipartite columns 220 apart, GAP = 50 of clear space between pieces.

import { GAP } from './generators.js';

// ---------- small graph utilities (simple, undirected view of the graph) ----------

/** Adjacency as Map(id -> Set(id)), loops dropped, parallel edges folded into one. */
function simpleAdjacency(nodes, edges) {
  const adj = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    adj.get(e.from).add(e.to);
    adj.get(e.to).add(e.from);
  }
  return adj;
}

/** Connected components (arrays of ids), by BFS. */
function components(nodes, adj) {
  const seen = new Set();
  const out = [];
  for (const n of nodes) {
    if (seen.has(n.id)) continue;
    const comp = [];
    const queue = [n.id];
    seen.add(n.id);
    while (queue.length) {
      const id = queue.shift();
      comp.push(id);
      for (const m of adj.get(id)) {
        if (!seen.has(m)) {
          seen.add(m);
          queue.push(m);
        }
      }
    }
    out.push(comp);
  }
  return out;
}

/** BFS from `start`; returns { dist: Map(id -> hops), far: the last id reached }. */
function bfs(start, adj) {
  const dist = new Map([[start, 0]]);
  const queue = [start];
  let far = start;
  while (queue.length) {
    const id = queue.shift();
    far = id;
    for (const m of adj.get(id)) {
      if (!dist.has(m)) {
        dist.set(m, dist.get(id) + 1);
        queue.push(m);
      }
    }
  }
  return { dist, far };
}

/** Two-color the component if possible: Map(id -> 0|1), or null if an odd cycle exists. */
function twoColor(ids, adj) {
  const color = new Map([[ids[0], 0]]);
  const queue = [ids[0]];
  while (queue.length) {
    const id = queue.shift();
    for (const m of adj.get(id)) {
      if (!color.has(m)) {
        color.set(m, 1 - color.get(id));
        queue.push(m);
      } else if (color.get(m) === color.get(id)) return null;
    }
  }
  return color;
}

// ---------- the individual layouts (all return Map(id -> {x, y}) around origin) ----------

/** Spacing constants, matching the generators' look. */
const SPACING = (r) => Math.max(60, 3.2 * r); // between neighbouring vertices
const LEVEL = 100; // vertical distance between tree levels
const COLUMN_GAP = 220; // between the two columns of a bipartite layout

/** The regular polygon, first vertex at the top, going clockwise (like the generators). */
function polygon(order, r) {
  const n = order.length;
  const R = Math.max(90, (SPACING(r)) / (2 * Math.sin(Math.PI / Math.max(n, 2))));
  const pos = new Map();
  order.forEach((id, k) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * k) / n;
    pos.set(id, { x: R * Math.cos(angle), y: R * Math.sin(angle) });
  });
  return pos;
}

/** A horizontal line in the given order. */
function line(order, r) {
  const s = SPACING(r);
  const pos = new Map();
  order.forEach((id, k) => pos.set(id, { x: k * s, y: 0 }));
  return pos;
}

/**
 * Tree levels: root on top. Classic tidy recursion — a leaf takes one slot of
 * width, an inner vertex as much as its children together, and sits centered
 * over them. That way subtrees never overlap and siblings stay together.
 */
function treeLevels(root, adj, r) {
  const s = SPACING(r);
  const pos = new Map();
  const width = new Map();
  const measure = (id, parent) => {
    let w = 0;
    for (const m of adj.get(id)) if (m !== parent) w += measure(m, id);
    width.set(id, Math.max(w, s));
    return width.get(id);
  };
  measure(root, null);
  const put = (id, parent, left, depth) => {
    pos.set(id, { x: left + width.get(id) / 2, y: depth * LEVEL });
    let x = left + (width.get(id) - [...adj.get(id)].filter((m) => m !== parent).reduce((a, m) => a + width.get(m), 0)) / 2;
    for (const m of adj.get(id)) {
      if (m === parent) continue;
      put(m, id, x, depth + 1);
      x += width.get(m);
    }
  };
  put(root, null, 0, 0);
  return pos;
}

/**
 * Bipartite columns, like the K_{m,n} generator: one side in a left column, the
 * other in a right one. The orders start from the current vertical order and then
 * each column is re-sorted a few times by the average position of its neighbours
 * in the other column — vertices connected to the same region drift together, so
 * most crossings comb out.
 */
function bipartiteColumns(ids, adj, color, r, nodeById) {
  const s = SPACING(r);
  const side = [ids.filter((id) => color.get(id) === 0), ids.filter((id) => color.get(id) === 1)];
  for (const col of side) col.sort((a, b) => nodeById.get(a).y - nodeById.get(b).y || a - b);
  for (let pass = 0; pass < 4; pass++) {
    const which = pass % 2 === 0 ? 1 : 0; // re-sort one column by the other, alternating
    const rank = new Map(side[1 - which].map((id, k) => [id, k]));
    const bary = (id) => {
      const ns = [...adj.get(id)].filter((m) => rank.has(m));
      return ns.length ? ns.reduce((a, m) => a + rank.get(m), 0) / ns.length : rank.size / 2;
    };
    side[which].sort((a, b) => bary(a) - bary(b) || a - b);
  }
  const pos = new Map();
  side.forEach((col, i) => {
    col.forEach((id, k) => {
      pos.set(id, { x: i === 0 ? -COLUMN_GAP / 2 : COLUMN_GAP / 2, y: (k - (col.length - 1) / 2) * s });
    });
  });
  return pos;
}

/**
 * The spring layout (Fruchterman–Reingold). Every pair repels with k²/d and every
 * edge attracts with d²/k, so d = k is the balance point: k is the ideal edge
 * length. Moves are capped by a "temperature" that cools over the rounds — big
 * early steps find the shape, small late ones settle it. Seeded from the current
 * positions (with a deterministic nudge for coincident vertices), so the same
 * drawing always beautifies the same way.
 */
function spring(ids, adj, r, nodeById) {
  const k = Math.max(100, 3.2 * r);
  const pos = new Map();
  ids.forEach((id, i) => {
    const n = nodeById.get(id);
    // the nudge: a tiny spiral by index, so identical positions still separate
    pos.set(id, { x: n.x + Math.cos(i * 2.4) * 0.01 * (i + 1), y: n.y + Math.sin(i * 2.4) * 0.01 * (i + 1) });
  });
  const rounds = 250;
  for (let t = 0; t < rounds; t++) {
    const temp = k * 0.6 * (1 - t / rounds) + 1;
    const disp = new Map(ids.map((id) => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = pos.get(ids[i]);
        const b = pos.get(ids[j]);
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d = Math.max(Math.hypot(dx, dy), 0.01);
        const f = (k * k) / d / d; // repulsion k²/d, divided by d again to normalize (dx, dy)
        disp.get(ids[i]).x += dx * f;
        disp.get(ids[i]).y += dy * f;
        disp.get(ids[j]).x -= dx * f;
        disp.get(ids[j]).y -= dy * f;
      }
    }
    for (const id of ids) {
      for (const m of adj.get(id)) {
        if (m <= id) continue;
        const a = pos.get(id);
        const b = pos.get(m);
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d = Math.max(Math.hypot(dx, dy), 0.01);
        const f = d / k; // attraction d²/k, normalized by d
        disp.get(id).x -= dx * f;
        disp.get(id).y -= dy * f;
        disp.get(m).x += dx * f;
        disp.get(m).y += dy * f;
      }
    }
    for (const id of ids) {
      const v = disp.get(id);
      const len = Math.max(Math.hypot(v.x, v.y), 0.01);
      const step = Math.min(len, temp);
      const p = pos.get(id);
      p.x += (v.x / len) * step;
      p.y += (v.y / len) * step;
    }
  }
  // If anything still sits closer than a comfortable spacing, scale the whole
  // picture up about its middle (scaling changes no crossings).
  let minD = Infinity;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      minD = Math.min(minD, Math.hypot(pos.get(ids[i]).x - pos.get(ids[j]).x, pos.get(ids[i]).y - pos.get(ids[j]).y));
    }
  }
  const s = SPACING(r);
  if (minD < s && minD > 0 && ids.length > 1) {
    const cx = ids.reduce((a, id) => a + pos.get(id).x, 0) / ids.length;
    const cy = ids.reduce((a, id) => a + pos.get(id).y, 0) / ids.length;
    const f = s / minD;
    for (const id of ids) {
      const p = pos.get(id);
      p.x = cx + (p.x - cx) * f;
      p.y = cy + (p.y - cy) * f;
    }
  }
  return pos;
}

// ---------- classification ----------

/** Walk a cycle component (every degree 2) and return the ids in cycle order. */
function cycleOrder(ids, adj) {
  const order = [ids[0]];
  const seen = new Set(order);
  while (order.length < ids.length) {
    const nexts = [...adj.get(order[order.length - 1])].filter((m) => !seen.has(m));
    if (nexts.length === 0) break; // shouldn't happen on a true cycle
    order.push(nexts[0]);
    seen.add(nexts[0]);
  }
  return order;
}

/** The order around the circle: numeric labels in label order, else the current angular order. */
function circleOrder(ids, nodeById) {
  const nodes = ids.map((id) => nodeById.get(id));
  if (nodes.every((n) => /^[0-9]+$/.test(n.label))) {
    return [...ids].sort((a, b) => Number(nodeById.get(a).label) - Number(nodeById.get(b).label) || a - b);
  }
  const cx = nodes.reduce((a, n) => a + n.x, 0) / nodes.length;
  const cy = nodes.reduce((a, n) => a + n.y, 0) / nodes.length;
  return [...ids].sort((a, b) => {
    const A = nodeById.get(a);
    const B = nodeById.get(b);
    return Math.atan2(A.y - cy, A.x - cx) - Math.atan2(B.y - cy, B.x - cx) || a - b;
  });
}

/** Lay out ONE connected component (ids) around the origin. */
function layoutComponent(ids, adj, nodeById) {
  const r = Math.max(...ids.map((id) => nodeById.get(id).radius));
  if (ids.length === 1) return new Map([[ids[0], { x: 0, y: 0 }]]);

  const degrees = ids.map((id) => adj.get(id).size);
  const m = degrees.reduce((a, d) => a + d, 0) / 2; // simple edges in the component
  const isTree = m === ids.length - 1;

  if (isTree && degrees.every((d) => d <= 2)) {
    // A path: walk it end to end.
    const end = ids.find((id) => adj.get(id).size <= 1);
    return line(cycleOrder([end, ...ids.filter((x) => x !== end)], adj), r);
  }
  if (isTree) {
    // Root at the center: the middle of a longest path (two BFS sweeps find its ends).
    const a = bfs(ids[0], adj).far;
    const { dist: fromA, far: b } = bfs(a, adj);
    const fromB = bfs(b, adj).dist;
    const diameter = fromA.get(b);
    const root = ids.find((id) => Math.max(fromA.get(id), fromB.get(id)) === Math.ceil(diameter / 2)) ?? a;
    return treeLevels(root, adj, r);
  }
  if (degrees.every((d) => d === 2)) return polygon(cycleOrder(ids, adj), r);

  const color = twoColor(ids, adj);
  if (color) return bipartiteColumns(ids, adj, color, r, nodeById);

  const dense = m >= 0.45 * ((ids.length * (ids.length - 1)) / 2);
  if (dense) return polygon(circleOrder(ids, nodeById), r); // crossings are unavoidable; the circle is the canonical drawing

  const regular = degrees.every((d) => d === degrees[0]);
  if (regular) {
    // A sparse regular graph could be a circulant (gorgeous on a circle, in label
    // order) or something like the Petersen graph (a tangle of chords on a circle,
    // but tidy sprung). Draw it both ways and keep the one with fewer edge
    // crossings — ties go to the circle, whose symmetry is worth more.
    const circ = polygon(circleOrder(ids, nodeById), r);
    const spr = spring(ids, adj, r, nodeById);
    return crossings(circ, ids, adj) <= crossings(spr, ids, adj) ? circ : spr;
  }

  return spring(ids, adj, r, nodeById);
}

/** Do segments ab and cd properly cross? (Shared endpoints don't count.) */
function segmentsCross(a, b, c, d) {
  const o = (p, q, s) => Math.sign((q.x - p.x) * (s.y - p.y) - (q.y - p.y) * (s.x - p.x));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

/** How many pairs of this component's edges cross, drawing every edge as a straight segment. */
function crossings(pos, ids, adj) {
  const pairs = [];
  for (const id of ids) for (const m of adj.get(id)) if (m > id) pairs.push([id, m]);
  let count = 0;
  for (let i = 0; i < pairs.length; i++) {
    for (let j = i + 1; j < pairs.length; j++) {
      const [a, b] = pairs[i];
      const [c, d] = pairs[j];
      if (a === c || a === d || b === c || b === d) continue;
      if (segmentsCross(pos.get(a), pos.get(b), pos.get(c), pos.get(d))) count++;
    }
  }
  return count;
}

// ---------- putting it together ----------

/**
 * Work out beautified positions for the whole graph. Returns [{id, x, y}, ...]
 * ready for graph.moveNodes, or null when there is nothing to do.
 */
export function beautifyPositions(graph) {
  if (graph.nodes.length === 0) return null;
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  const adj = simpleAdjacency(graph.nodes, graph.edges);
  const comps = components(graph.nodes, adj);

  // Lay each piece out around its own origin, measure it, then line the pieces up
  // left to right in their CURRENT left-to-right order.
  const pieces = comps.map((ids) => {
    const pos = layoutComponent(ids, adj, nodeById);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const id of ids) {
      const p = pos.get(id);
      const r = nodeById.get(id).radius;
      minX = Math.min(minX, p.x - r);
      maxX = Math.max(maxX, p.x + r);
      minY = Math.min(minY, p.y - r);
      maxY = Math.max(maxY, p.y + r);
    }
    const oldX = ids.reduce((a, id) => a + nodeById.get(id).x, 0) / ids.length;
    return { ids, pos, minX, maxX, minY, maxY, oldX };
  });
  pieces.sort((a, b) => a.oldX - b.oldX);

  const out = [];
  let cursor = 0;
  for (const piece of pieces) {
    const shiftX = cursor - piece.minX;
    const midY = (piece.minY + piece.maxY) / 2;
    for (const id of piece.ids) {
      const p = piece.pos.get(id);
      out.push({ id, x: p.x + shiftX, y: p.y - midY });
    }
    cursor += piece.maxX - piece.minX + 2 * GAP;
  }

  // Center the whole arrangement where the middle of the drawing used to be.
  const oldCx = graph.nodes.reduce((a, n) => a + n.x, 0) / graph.nodes.length;
  const oldCy = graph.nodes.reduce((a, n) => a + n.y, 0) / graph.nodes.length;
  const newCx = out.reduce((a, u) => a + u.x, 0) / out.length;
  const newCy = out.reduce((a, u) => a + u.y, 0) / out.length;
  for (const u of out) {
    u.x = Math.round(u.x + oldCx - newCx);
    u.y = Math.round(u.y + oldCy - newCy);
  }
  return out;
}
