// faces.js — the FACES of the drawing, for the paint bucket: the regions the lines
// cut the plane into. Lines are taken exactly as drawn (curves included), and a
// crossing of two lines counts as a corner, so a pentagram has a pentagon face in
// the middle even though no vertex sits there.
//
// How it works (the classic "planar arrangement" construction):
//   1. Every edge is a chain of short straight pieces (its polyline). Wherever two
//      pieces cross, both are cut there and the crossing becomes a corner shared
//      by both. Now the pieces only meet at corners: a plane graph.
//   2. Walk the faces. At every corner, sort the pieces leaving it by angle. Then
//      from any directed piece u→v, the face continues along the piece that comes
//      next AROUND v after v→u. Doing this from every directed piece visits every
//      face boundary exactly once — like walking a maze with one hand on the wall.
//   3. The shoelace formula gives each boundary walk a signed area. Bounded faces
//      come out positive; each connected piece of the drawing also yields one
//      negative walk: its OUTSIDE boundary.
//   4. A drawing piece sitting inside a face of another piece is a hole in that
//      face (the face is the region between them).
// The face containing a point is the smallest bounded face around it; if no
// bounded face contains it, the point is in the unbounded outer face, which the
// paint bucket refuses.
//
// Fills remember their face by its SIGNATURE — the sorted ids of the edges around
// it — which survives moving nodes, plus an anchor point (an offset from the
// middle of those edges' end nodes) to tell faces apart if two share a signature,
// and to find a new home if the face itself changes (an edge added or removed).
//
// Results are cached per graph version: the faces are worked out at most once per
// change, however many times they are asked for.

const TOUCH = 1e-7; // a crossing this close to a piece's end is AT that end

// ---------------------------------------------------------------- arrangement

function buildFaces(graph) {
  // --- corners (vertices) ---
  const vx = [];
  const vy = [];
  const parent = []; // union-find: corners found to coincide are merged
  const newVertex = (x, y) => {
    vx.push(x);
    vy.push(y);
    parent.push(parent.length);
    return parent.length - 1;
  };
  const find = (v) => {
    while (parent[v] !== v) {
      parent[v] = parent[parent[v]];
      v = parent[v];
    }
    return v;
  };
  const union = (a, b) => {
    a = find(a);
    b = find(b);
    if (a !== b) parent[b] = a;
  };

  // Several lines through ONE point (the diagonals of a regular polygon all meet at
  // its center) must share ONE corner there. Each pair of lines computes its
  // crossing separately, with rounding differences, so a crossing that lands
  // within SNAP of an earlier one reuses it. A spatial hash keeps that lookup fast.
  const SNAP = 1e-3;
  const grid = new Map();
  const cellKey = (x, y) => `${Math.floor(x / SNAP)},${Math.floor(y / SNAP)}`;
  const crossingVertex = (x, y) => {
    const cx = Math.floor(x / SNAP);
    const cy = Math.floor(y / SNAP);
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        for (const v of grid.get(`${cx + i},${cy + j}`) ?? []) {
          if (Math.abs(vx[v] - x) <= SNAP && Math.abs(vy[v] - y) <= SNAP) return v;
        }
      }
    }
    const v = newVertex(x, y);
    const k = cellKey(x, y);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(v);
    return v;
  };

  const nodeVertex = new Map(); // node id -> its corner (an edge's ends are node centers)
  for (const n of graph.nodes) nodeVertex.set(n.id, newVertex(n.x, n.y));

  // --- pieces (segments), from every edge's polyline ---
  const segs = []; // { a, b, edge, splits: [{t, v}] }
  const edgeBoxes = []; // per edge: { first, last, minX, minY, maxX, maxY } (indices into segs)
  for (const e of graph.edges) {
    const pts = graph.edgePolyline(e);
    if (pts.length < 2) continue;
    // Corners along the line. Its ends must be the node centers' corners so lines
    // meeting at a node connect; a line that ENDS BESIDE the center (parallel lines
    // are drawn side by side) gets a short connector to the center, hidden under
    // the node's disc.
    const ids = pts.map((p) => newVertex(p.x, p.y));
    const a = graph.getNode(e.from);
    const b = graph.getNode(e.to);
    if (pts[0].x === a.x && pts[0].y === a.y) ids[0] = nodeVertex.get(e.from);
    else ids.unshift(nodeVertex.get(e.from));
    const lastPt = pts[pts.length - 1];
    if (lastPt.x === b.x && lastPt.y === b.y) ids[ids.length - 1] = nodeVertex.get(e.to);
    else ids.push(nodeVertex.get(e.to));
    const first = segs.length;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let k = 0; k + 1 < ids.length; k++) {
      const a = ids[k];
      const b = ids[k + 1];
      if (vx[a] === vx[b] && vy[a] === vy[b]) continue; // zero length: nothing to cut
      segs.push({ a, b, edge: e.id, splits: [] });
      minX = Math.min(minX, vx[a], vx[b]);
      maxX = Math.max(maxX, vx[a], vx[b]);
      minY = Math.min(minY, vy[a], vy[b]);
      maxY = Math.max(maxY, vy[a], vy[b]);
    }
    if (segs.length > first) edgeBoxes.push({ first, last: segs.length, minX, minY, maxX, maxY });
  }

  // --- 1. cut pieces where they cross ---
  // Only pieces of edges whose bounding boxes overlap can cross.
  const crossPair = (s1, s2) => {
    if (s1.a === s2.a || s1.a === s2.b || s1.b === s2.a || s1.b === s2.b) return; // already share a corner
    const x1 = vx[s1.a], y1 = vy[s1.a];
    const dx1 = vx[s1.b] - x1, dy1 = vy[s1.b] - y1;
    const x2 = vx[s2.a], y2 = vy[s2.a];
    const dx2 = vx[s2.b] - x2, dy2 = vy[s2.b] - y2;
    const den = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(den) < 1e-12) return; // parallel (overlapping pieces are not handled)
    const t = ((x2 - x1) * dy2 - (y2 - y1) * dx2) / den;
    const u = ((x2 - x1) * dy1 - (y2 - y1) * dx1) / den;
    if (t < -TOUCH || t > 1 + TOUCH || u < -TOUCH || u > 1 + TOUCH) return;
    // Which corner is it? An existing end if the crossing is at one, else a new one.
    const tEnd = t <= TOUCH ? s1.a : t >= 1 - TOUCH ? s1.b : null;
    const uEnd = u <= TOUCH ? s2.a : u >= 1 - TOUCH ? s2.b : null;
    if (tEnd != null && uEnd != null) return union(tEnd, uEnd); // two ends meet: one corner
    const v = tEnd ?? uEnd ?? crossingVertex(x1 + t * dx1, y1 + t * dy1);
    if (tEnd == null) s1.splits.push({ t, v });
    if (uEnd == null) s2.splits.push({ t: u, v });
  };
  for (let i = 0; i < edgeBoxes.length; i++) {
    const A = edgeBoxes[i];
    // pieces of the same edge can cross too (a looping curve), so j starts at i
    for (let j = i; j < edgeBoxes.length; j++) {
      const B = edgeBoxes[j];
      if (A.maxX < B.minX || B.maxX < A.minX || A.maxY < B.minY || B.maxY < A.minY) continue;
      for (let p = A.first; p < A.last; p++) {
        for (let q = i === j ? p + 1 : B.first; q < B.last; q++) crossPair(segs[p], segs[q]);
      }
    }
  }

  // --- the plane graph: cut pieces between corners, both directions ---
  const out = new Map(); // corner -> [{ to, edge, angle, index }]
  const halves = []; // { from, to, edge }
  const seen = new Set();
  const addPiece = (a, b, edge) => {
    a = find(a);
    b = find(b);
    if (a === b) return;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (seen.has(key)) return; // the same piece twice (two lines laid exactly on top)
    seen.add(key);
    for (const [from, to] of [[a, b], [b, a]]) {
      const h = { from, to, edge, angle: Math.atan2(vy[to] - vy[from], vx[to] - vx[from]) };
      halves.push(h);
      if (!out.has(from)) out.set(from, []);
      out.get(from).push(h);
    }
  };
  for (const s of segs) {
    s.splits.sort((p, q) => p.t - q.t);
    let prev = s.a;
    for (const { v } of s.splits) {
      addPiece(prev, v, s.edge);
      prev = v;
    }
    addPiece(prev, s.b, s.edge);
  }
  for (const list of out.values()) {
    list.sort((p, q) => p.angle - q.angle);
    list.forEach((h, i) => (h.index = i));
  }
  const twinOf = (h) => out.get(h.to).find((g) => g.to === h.from);

  // --- components (for nesting faces inside faces) ---
  const comp = new Map();
  {
    const cp = new Map();
    const cf = (v) => {
      while (cp.get(v) !== v) v = cp.get(v);
      return v;
    };
    for (const v of out.keys()) cp.set(v, v);
    for (const h of halves) {
      const a = cf(h.from);
      const b = cf(h.to);
      if (a !== b) cp.set(b, a);
    }
    for (const v of out.keys()) comp.set(v, cf(v));
  }

  // --- 2 & 3. walk every face boundary; signed area by the shoelace formula ---
  const walked = new Set();
  const bounded = [];
  const outers = [];
  for (const start of halves) {
    if (walked.has(start)) continue;
    const corners = [];
    const edges = new Set();
    let h = start;
    let guard = halves.length + 1;
    while (!walked.has(h) && guard-- > 0) {
      walked.add(h);
      corners.push(h.from);
      edges.add(h.edge);
      // The next piece of this face: the one just before the way back, around h.to.
      const back = twinOf(h);
      const around = out.get(h.to);
      h = around[(back.index - 1 + around.length) % around.length];
    }
    const pts = corners.map((v) => ({ x: vx[v], y: vy[v] }));
    let area = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      area += p.x * q.y - q.x * p.y;
    }
    area /= 2;
    const face = { pts, area: Math.abs(area), comp: comp.get(corners[0]), sig: [...edges].sort((a, b) => a - b), holes: [], box: box(pts) };
    if (area > 1e-6) bounded.push(face);
    else if (area < -1e-6) outers.push(face); // a component's outside (a tree's walk has no area: neither)
  }

  // --- 4. a component inside a face of another component is a hole in it ---
  for (const o of outers) {
    let best = null;
    for (const f of bounded) {
      if (f.comp === o.comp || f.area <= o.area) continue;
      if (!inBox(f.box, o.pts[0]) || !inPolygon(o.pts[0], f.pts)) continue;
      if (!best || f.area < best.area) best = f;
    }
    if (best) best.holes.push(o.pts);
  }

  return { faces: bounded };
}

// ---------------------------------------------------------------- geometry helpers

function box(pts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

const inBox = (b, p) => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;

/** Ray casting: is p inside the (closed) polygon pts? */
export function inPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Is p inside face f (inside its boundary and not in one of its holes)? */
export function inFace(p, f) {
  return inBox(f.box, p) && inPolygon(p, f.pts) && !f.holes.some((h) => inPolygon(p, h));
}

// ---------------------------------------------------------------- public API

const cache = new WeakMap(); // graph -> { version, faces, resolved }

/** All bounded faces of the drawing: [{ pts, holes, area, sig, box }]. */
export function getFaces(graph) {
  let c = cache.get(graph);
  if (!c || c.version !== graph.version) {
    c = { version: graph.version, ...buildFaces(graph), resolved: null };
    cache.set(graph, c);
  }
  return c.faces;
}

/** The bounded face containing world point p, or null when p is in the outer face. */
export function faceAt(graph, p) {
  let best = null;
  for (const f of getFaces(graph)) {
    if (!inBox(f.box, p) || !inPolygon(p, f.pts)) continue;
    if (!best || f.area < best.area) best = f; // nested faces: the innermost one
  }
  return best;
}

/** The middle of the end nodes of these edges (deleted ones are skipped), or null. */
function anchorBase(graph, nodeIds) {
  const ns = nodeIds.map((id) => graph.getNode(id)).filter(Boolean);
  if (ns.length === 0) return null;
  return { x: ns.reduce((a, n) => a + n.x, 0) / ns.length, y: ns.reduce((a, n) => a + n.y, 0) / ns.length };
}

/** What a new fill of `face`, clicked at p, should remember: { sig, anchor }. */
export function faceIdentity(graph, face, p) {
  const nodes = new Set();
  for (const id of face.sig) {
    const e = graph.getEdge(id);
    if (e) {
      nodes.add(e.from);
      nodes.add(e.to);
    }
  }
  const nodeIds = [...nodes].sort((a, b) => a - b);
  const base = anchorBase(graph, nodeIds) ?? p;
  return { sig: face.sig, anchor: { nodes: nodeIds, dx: p.x - base.x, dy: p.y - base.y } };
}

/** Where a fill's anchor point is now (it follows the nodes it was measured from). */
export function anchorPoint(graph, fill) {
  const base = anchorBase(graph, fill.anchor.nodes);
  return base ? { x: base.x + fill.anchor.dx, y: base.y + fill.anchor.dy } : null;
}

/**
 * Which face each fill covers now: Map(fill id -> face). A fill keeps the face
 * with its signature (the anchor decides between twins). If that face is gone —
 * an edge around it was deleted or a new one cut it — the fill moves to whatever
 * face its anchor point is in now (so deleting a wall spreads the paint over the
 * merged room). A face shows at most one fill: an exact match beats a moved
 * fill, and between moved fills the most recent wins. Fills with nowhere to go
 * (their anchor is in the outer face) are simply not shown.
 */
export function resolveFills(graph) {
  const faces = getFaces(graph);
  const c = cache.get(graph);
  if (c.resolved) return c.resolved;
  const resolved = new Map();
  const taken = new Set();
  const moved = [];
  for (const fill of graph.fills) {
    const key = fill.sig.join(',');
    const twins = faces.filter((f) => f.sig.join(',') === key);
    let face = twins[0] ?? null;
    if (twins.length > 1) {
      const a = anchorPoint(graph, fill);
      face = (a && twins.find((f) => inFace(a, f))) ?? twins[0];
    }
    if (face && !taken.has(face)) {
      resolved.set(fill.id, face);
      taken.add(face);
    } else if (!face) moved.push(fill);
  }
  for (let i = moved.length - 1; i >= 0; i--) {
    const a = anchorPoint(graph, moved[i]);
    const face = a && faceAt(graph, a);
    if (face && !taken.has(face)) {
      resolved.set(moved[i].id, face);
      taken.add(face);
    }
  }
  c.resolved = resolved;
  return resolved;
}

/** The fill currently shown on `face`, or null. */
export function fillOnFace(graph, face) {
  for (const [id, f] of resolveFills(graph)) if (f === face) return graph.fills.find((x) => x.id === id) ?? null;
  return null;
}
