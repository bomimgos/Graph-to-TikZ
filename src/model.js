// model.js — the single source of truth.
// The canvas draws FROM this and (later) the TikZ exporter prints FROM this.
// Nothing in here knows about the screen or the mouse. (Default styles are
// handed in by main.js, so this file doesn't import the theme.)

import { distSqPointSegment, segmentsCross } from './geometry.js';
import { computeShape, curveForMidpoint, emptiestDirection, framePoint, labelPlacement, pointAt, shapePoints, DEFAULT_LAYOUT } from './edgeshape.js';

// Rules about what values are allowed. The model enforces them, so no matter
// which part of the UI edits something, bad values can't get in.
export const MAX_LABEL_LENGTH = 3;
/** At most this many edges may join the same two nodes (or loop on the same node). */
export const MAX_EDGES_BETWEEN = 5;
export const RADIUS_MIN = 8;
export const RADIUS_MAX = 80;
export const LINE_TYPES = ['solid', 'dashed', 'dotted'];
/** Line thickness presets; how thick each one draws is the theme's business (theme.edge.widths). */
export const LINE_WIDTHS = ['thin', 'normal', 'thick'];

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Deep copies for snapshots (so a snapshot never shares objects with the live model). */
const copyMark = (m) => ({ ...m, points: m.points.map((p) => ({ x: p.x, y: p.y })) });
const copyFill = (f) => ({ ...f, sig: [...f.sig], anchor: { ...f.anchor, nodes: [...f.anchor.nodes] } });

/**
 * Keep only the valid parts of an edge style: { color, lineType, width, directed, curve, label }.
 * `curve` is null (let the editor place the edge automatically), { along, perp } (one
 * bend handle: where the middle of the curve sits relative to the chord), or
 * { points: [{along, perp} x3], shown } (a smooth curve through three such places;
 * `shown` = whether their handles are offered for dragging). See edgeshape.js.
 * Curves are replaced, never edited in place, so a snapshot taken for undo can
 * share them safely.
 */
function cleanEdgeStyle(style) {
  const out = {};
  if (typeof style.color === 'string' && HEX_COLOR.test(style.color)) out.color = style.color.toLowerCase();
  if (LINE_TYPES.includes(style.lineType)) out.lineType = style.lineType;
  if (LINE_WIDTHS.includes(style.width)) out.width = style.width;
  if (typeof style.directed === 'boolean') out.directed = style.directed;
  // An edge's label is cut to the same length as a node's.
  if (typeof style.label === 'string') out.label = [...style.label].slice(0, MAX_LABEL_LENGTH).join('');
  if (style.curve === null) out.curve = null;
  else if (style.curve?.points) {
    const pts = style.curve.points;
    if (Array.isArray(pts) && pts.length === 3 && pts.every((q) => Number.isFinite(q?.along) && Number.isFinite(q?.perp))) {
      out.curve = { points: pts.map((q) => ({ along: q.along, perp: q.perp })), shown: style.curve.shown !== false };
    }
  } else if (style.curve && Number.isFinite(style.curve.along) && Number.isFinite(style.curve.perp)) {
    out.curve = { along: style.curve.along, perp: style.curve.perp };
  }
  return out;
}

/** Edges joining the same two nodes (either direction) share a key; loops share one per node. */
function pairKey(e) {
  if (e.from === e.to) return `loop:${e.from}`;
  return e.from < e.to ? `${e.from}-${e.to}` : `${e.to}-${e.from}`;
}

export class Graph {
  /**
   * @param {{ node: {radius:number, fill:string, stroke:string},
   *           edge: {color:string, lineType:string, width:string, directed:boolean} }} defaults
   *        Style copied onto every new node / edge.
   */
  constructor(defaults) {
    this.defaults = defaults; // also: optional `layout` = { parallelSpacing, curveStep, loopScale } (see edgeshape.js)
    /** @type {{id:number, x:number, y:number, label:string, radius:number, fill:string, stroke:string}[]} */
    this.nodes = [];
    /** An edge points from `from` to `to`; if `directed`, the arrowhead is at `to`. */
    /** @type {{id:number, from:number, to:number, color:string, lineType:string, width:string, directed:boolean}[]} */
    this.edges = [];
    /**
     * Ink ("marks"): decoration drawn over the graph, never exported to TikZ, in
     * the order it was made. Two kinds, both with points in world coordinates (a
     * single point is a dot) and a `width` (world units):
     *   * highlighter strokes { id, kind: 'pen', points, color, width, opacity }
     *   * rubbings-out by the eraser's standard mode { id, kind: 'erase', points, width }:
     *     they wipe away the ink made BEFORE them wherever they pass (like a real
     *     eraser), and later ink draws over them normally.
     * They live in the model so that undo brings them back.
     */
    this.marks = [];
    /**
     * Paint-bucket fills: colored FACES of the drawing (regions enclosed by lines;
     * see faces.js). { id, color, opacity, sig, anchor } where `sig` is the sorted
     * list of the ids of the edges around the face — the face's identity, which
     * survives moving nodes — and `anchor` = { nodes, dx, dy } is the clicked point
     * as an offset from the middle of those edges' end nodes (used to tell faces
     * apart when two share a signature, and to find where a fill belongs after its
     * face changes shape). Fills ARE exported to TikZ.
     */
    this.fills = [];
    this._nodeById = new Map(); // O(1) lookup, so drawing an edge can find its endpoints fast
    this._edgeById = new Map();
    this._nextNodeId = 1; // internal ids: unique forever, never reused, never shown to the user
    this._nextEdgeId = 1;
    this._nextMarkId = 1;
    this._nextFillId = 1;
    this._listeners = new Set();
    this._batchDepth = 0;
    this._dirty = false;
    this.version = 0; // goes up on every change; History uses it to tell whether anything happened
  }

  // ---- change notification -------------------------------------------------
  // The renderer subscribes here and redraws whenever the model changes.
  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    this.version++;
    if (this._batchDepth > 0) {
      this._dirty = true; // inside batch(): remember, and notify once at the end
      return;
    }
    for (const fn of this._listeners) fn();
  }

  /**
   * Run `fn` and notify listeners ONCE afterwards, however many changes it made.
   * Making a 40-node complete graph is ~800 changes; without this every one of
   * them would wake the renderer and the side panel. Later this is also the
   * natural unit for undo ("undo the whole batch").
   */
  batch(fn) {
    this._batchDepth++;
    try {
      fn();
    } finally {
      this._batchDepth--;
      if (this._batchDepth === 0 && this._dirty) {
        this._dirty = false;
        this._emit();
      }
    }
  }

  // ---- nodes ---------------------------------------------------------------
  /**
   * The label for a new node: the smallest positive whole number that no
   * existing node is already labelled with. So an empty canvas starts at "1",
   * and deleting node "2" from 1,2,3 means the next new node is "2" again.
   * (We look at labels, not ids, because labels are editable.)
   */
  _nextLabel() {
    const used = new Set(this.nodes.map((n) => n.label));
    let k = 1;
    while (used.has(String(k))) k++;
    return String(k);
  }

  addNode(x, y) {
    const id = this._nextNodeId++;
    const node = { id, x, y, label: this._nextLabel(), ...this.defaults.node };
    this.nodes.push(node);
    this._nodeById.set(id, node);
    this._emit();
    return node;
  }

  getNode(id) {
    return this._nodeById.get(id) ?? null;
  }

  moveNode(id, x, y) {
    this.moveNodes([{ id, x, y }]);
  }

  /** Move several nodes at once: updates = [{id, x, y}, ...]. One notification. */
  moveNodes(updates) {
    let changed = false;
    for (const u of updates) {
      const n = this.getNode(u.id);
      if (!n || (n.x === u.x && n.y === u.y)) continue;
      n.x = u.x;
      n.y = u.y;
      changed = true;
    }
    if (changed) this._emit();
  }

  /**
   * Change some properties of a node. Only known keys are read, and each value
   * is sanitized: labels are cut to MAX_LABEL_LENGTH characters, radius is
   * rounded and clamped, colors must be #rrggbb.
   */
  updateNode(id, patch) {
    const n = this.getNode(id);
    if (!n) return;
    let changed = false;
    const set = (key, value) => {
      if (n[key] !== value) {
        n[key] = value;
        changed = true;
      }
    };

    if ('label' in patch) {
      set('label', [...String(patch.label)].slice(0, MAX_LABEL_LENGTH).join(''));
    }
    if ('radius' in patch) {
      const v = Math.round(Number(patch.radius));
      if (Number.isFinite(v)) set('radius', Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, v)));
    }
    for (const key of ['fill', 'stroke']) {
      if (key in patch && HEX_COLOR.test(patch[key])) set(key, patch[key].toLowerCase());
    }
    if (changed) this._emit();
  }

  /**
   * Hit-test: the topmost node whose circle contains the point (x, y), or null.
   * Each node uses its OWN radius. A point is inside a circle when its distance
   * to the center is <= radius, and comparing squared distances avoids a square
   * root. `padding` grows every node's hit area (used to keep a new node from
   * overlapping existing ones: pass the new node's radius).
   */
  nodeAt(x, y, padding = 0) {
    for (let i = this.nodes.length - 1; i >= 0; i--) {
      const n = this.nodes[i];
      const r = n.radius + padding;
      const dx = x - n.x;
      const dy = y - n.y;
      if (dx * dx + dy * dy <= r * r) return n;
    }
    return null;
  }

  // ---- edges ---------------------------------------------------------------
  // Several edges may join the same two nodes (up to MAX_EDGES_BETWEEN, counting
  // both directions together: a→b and b→a are the same pair), and a node may have
  // loops (a = b), also up to MAX_EDGES_BETWEEN.
  /** How many edges join a and b (or, if a === b, how many loops sit on a). */
  edgeCount(a, b) {
    let n = 0;
    for (const e of this.edges) {
      if ((e.from === a && e.to === b) || (e.from === b && e.to === a)) n++;
    }
    return n;
  }

  hasEdge(a, b) {
    return this.edgeCount(a, b) > 0;
  }

  canAddEdge(a, b) {
    return this.edgeCount(a, b) < MAX_EDGES_BETWEEN;
  }

  /**
   * Join node a to node b. `style` may override the defaults for this edge:
   * { color, lineType, directed, curve }. Anything invalid in it is ignored.
   */
  addEdge(a, b, style = {}) {
    if (!this.canAddEdge(a, b)) return null;
    const edge = { id: this._nextEdgeId++, from: a, to: b, curve: null, label: '', ...this.defaults.edge, ...cleanEdgeStyle(style) };
    this.edges.push(edge);
    this._edgeById.set(edge.id, edge);
    this._emit();
    return edge;
  }

  getEdge(id) {
    return this._edgeById.get(id) ?? null;
  }

  /** Change an edge's color (#rrggbb), lineType (one of LINE_TYPES), width (one of LINE_WIDTHS), directed (true/false), curve ({along, perp} or null) and/or label (text). */
  updateEdge(id, patch) {
    const e = this.getEdge(id);
    if (!e) return;
    let changed = false;
    const sameCurve = (a, b) => {
      if (!a || !b) return a === b;
      if (a.points || b.points) {
        return (
          !!a.points === !!b.points &&
          a.shown === b.shown &&
          a.points.every((q, i) => q.along === b.points[i].along && q.perp === b.points[i].perp)
        );
      }
      return a.along === b.along && a.perp === b.perp;
    };
    for (const [key, value] of Object.entries(cleanEdgeStyle(patch))) {
      // A curve is a small object, so "same" means same numbers, not the same object.
      const same = key === 'curve' ? sameCurve(value, e.curve) : e[key] === value;
      if (!same) {
        e[key] = value;
        changed = true;
      }
    }
    if (changed) this._emit();
  }

  /** The middle of edge `e` as drawn (loops included): where its label popup is anchored. */
  edgeMiddle(e) {
    return pointAt(this.edgeShape(e), 0.5);
  }

  /**
   * Where and how edge `e`'s label is drawn ({x, y, angle}), or null if it has none.
   * `offset` is how far from the line the text's center sits (see labelPlacement).
   */
  edgeLabelPlacement(e, offset) {
    if (!e.label) return null;
    const shape = this.edgeShape(e);
    if (e.from === e.to) return labelPlacement(shape, { awayFrom: this.getNode(e.from), offset });
    const others = (this._derived().pairEdges.get(pairKey(e)) ?? [])
      .filter((o) => o !== e)
      .map((o) => pointAt(this.edgeShape(o), 0.5));
    return labelPlacement(shape, { others, offset });
  }

  /**
   * The draggable handles of edge `e`, as world points in order: three for a
   * three-point edge whose handles are shown, one (the middle of the edge as
   * drawn) for any other edge, none for loops (a loop's shape is chosen
   * automatically) and for a three-point edge whose handles are hidden.
   */
  edgeHandles(e) {
    if (e.from === e.to) return [];
    if (e.curve?.points) {
      if (!e.curve.shown) return [];
      const a = this.getNode(e.from);
      const b = this.getNode(e.to);
      return e.curve.points.map((q) => framePoint(a, b, q));
    }
    return [pointAt(this.edgeShape(e), 0.5)];
  }

  /** The ONE bend handle of an ordinary edge; null for loops and three-point edges. */
  edgeHandle(e) {
    if (e.curve?.points) return null;
    const hs = this.edgeHandles(e);
    return hs.length === 1 ? hs[0] : null;
  }

  /**
   * Bend an edge so that its middle passes through the world point `m`. The edge
   * then stays where it was put (it is no longer arranged automatically with the
   * other edges between the same two nodes) until its curve is reset.
   */
  bendEdge(id, m) {
    const e = this.getEdge(id);
    if (!e || e.from === e.to) return;
    this.updateEdge(id, { curve: curveForMidpoint(this.getNode(e.from), this.getNode(e.to), m) });
  }

  /** Move point `k` (0..2) of a three-point edge to the world point `m`. */
  bendEdgePoint(id, k, m) {
    const e = this.getEdge(id);
    if (!e?.curve?.points) return;
    const points = e.curve.points.map((q, i) =>
      i === k ? curveForMidpoint(this.getNode(e.from), this.getNode(e.to), m) : q
    );
    this.updateEdge(id, { curve: { points, shown: true } });
  }

  /**
   * The "3 points" toggle. On: give the edge three shaping points — where it
   * already passes a quarter, half and three quarters of the way along, so the
   * line does not move — and show their handles; an edge that already has points
   * just gets its handles back. Off: hide the handles, KEEPING the shape.
   */
  setThreePoint(id, on) {
    const e = this.getEdge(id);
    if (!e || e.from === e.to) return;
    if (!on) {
      if (e.curve?.points) this.updateEdge(id, { curve: { points: e.curve.points, shown: false } });
      return;
    }
    if (e.curve?.points) return this.updateEdge(id, { curve: { points: e.curve.points, shown: true } });
    const a = this.getNode(e.from);
    const b = this.getNode(e.to);
    const shape = this.edgeShape(e);
    const points = [0.25, 0.5, 0.75].map((t) => curveForMidpoint(a, b, pointAt(shape, t)));
    this.updateEdge(id, { curve: { points, shown: true } });
  }

  // ---- where edges are drawn ---------------------------------------------------
  // Everything here is DERIVED from the nodes and edges, so it is cached per
  // `version` and thrown away the moment anything changes.
  _derived() {
    if (this._derivedCache?.version === this.version) return this._derivedCache;

    // Group the edges that join the same pair (or loop on the same node), in
    // creation order; each edge's position in its group is its "slot". Edges
    // shaped by hand (edge.curve) are not part of any group: they stay where the
    // user put them, and the others are arranged around them.
    const groups = new Map();
    for (const e of this.edges) {
      if (e.curve && e.from !== e.to) continue;
      if (!groups.has(pairKey(e))) groups.set(pairKey(e), []);
      groups.get(pairKey(e)).push(e);
    }
    // Every edge of each pair (hand-shaped ones too), for placing labels away from siblings.
    const pairEdges = new Map();
    for (const e of this.edges) {
      if (!pairEdges.has(pairKey(e))) pairEdges.set(pairKey(e), []);
      pairEdges.get(pairKey(e)).push(e);
    }
    const slots = new Map();
    let chords = null;
    for (const [key, group] of groups) {
      // A group of two or more can be arranged on both sides of its first edge,
      // or all on the freer side if one side is crowded.
      let side = 0;
      if (!key.startsWith('loop:') && group.length >= 2) {
        chords ??= this.edges.filter((e) => e.from !== e.to);
        side = this._pickSide(key, group, chords);
      }
      group.forEach((e, index) => slots.set(e.id, { index, count: group.length, side }));
    }
    this._derivedCache = { version: this.version, slots, pairEdges, loopAngles: new Map(), shapes: new Map(), polylines: new Map() };
    return this._derivedCache;
  }

  /**
   * Which way should a group of repeat edges between the same two nodes bend?
   * Returns +1 or -1 (all on that side of the first edge, arcing away from it) when
   * one side is clearly freer, or 0 (spread evenly on both sides) when neither is.
   *
   * Idea: lay the group out each way and count what the NEW edges (every edge but
   * the first) would run into. Hitting another node costs 3, crossing another
   * edge's straight line costs 1. (Other edges are judged by their straight
   * center-to-center lines, not their own curves: those curves are being decided
   * at the same moment, and judging by them would be circular.) On the rim of a
   * complete graph the inner side is full of lines and the outer side is empty, so
   * repeat edges go outward.
   */
  _pickSide(key, group, chords) {
    const layout = this.defaults.layout ?? DEFAULT_LAYOUT;
    const first = group[0];
    const ends = new Set([first.from, first.to]);
    const cost = (side) => {
      let total = 0;
      for (let i = 1; i < group.length; i++) {
        const e = group[i];
        const shape = computeShape(e, this.getNode(e.from), this.getNode(e.to), { index: i, count: group.length, side }, 0, layout);
        const pts = shapePoints(shape, 12);
        for (const n of this.nodes) {
          if (ends.has(n.id)) continue;
          let nearest = Infinity;
          for (let j = 0; j + 1 < pts.length; j++) nearest = Math.min(nearest, distSqPointSegment(n, pts[j], pts[j + 1]));
          if (Math.sqrt(nearest) < n.radius + 3) total += 3;
        }
        for (const c of chords) {
          if (pairKey(c) === key) continue; // the group's own edges don't count against it
          const p = this.getNode(c.from);
          const q = this.getNode(c.to);
          for (let j = 0; j + 1 < pts.length; j++) {
            if (segmentsCross(pts[j], pts[j + 1], p, q)) {
              total += 1;
              break;
            }
          }
        }
      }
      return total;
    };
    const plus = cost(1);
    const minus = cost(-1);
    return plus < minus ? 1 : minus < plus ? -1 : 0;
  }

  /** Direction loops on node `id` should face: the emptiest angle around it. */
  _loopAngle(id) {
    const d = this._derived();
    if (!d.loopAngles.has(id)) {
      const n = this.getNode(id);
      const angles = [];
      for (const e of this.edges) {
        if (e.from === e.to) continue;
        const other = e.from === id ? this.getNode(e.to) : e.to === id ? this.getNode(e.from) : null;
        if (other) angles.push(Math.atan2(other.y - n.y, other.x - n.x));
      }
      d.loopAngles.set(id, emptiestDirection(angles));
    }
    return d.loopAngles.get(id);
  }

  /** The geometry of one edge: a line, a curve or a loop (see edgeshape.js). */
  edgeShape(e) {
    const d = this._derived();
    let shape = d.shapes.get(e.id);
    if (!shape) {
      const a = this.getNode(e.from);
      const b = this.getNode(e.to);
      const loopAngle = e.from === e.to ? this._loopAngle(e.from) : 0;
      shape = computeShape(e, a, b, d.slots.get(e.id), loopAngle, this.defaults.layout ?? DEFAULT_LAYOUT);
      d.shapes.set(e.id, shape);
    }
    return shape;
  }

  /** An edge as a chain of short straight pieces, for hit-testing and bounding boxes. */
  edgePolyline(e) {
    const d = this._derived();
    let pts = d.polylines.get(e.id);
    if (!pts) {
      pts = shapePoints(this.edgeShape(e));
      d.polylines.set(e.id, pts);
    }
    return pts;
  }

  /**
   * The topmost edge passing within `tolerance` (world units) of the point, or
   * null. Uses the edge's real shape, so it works on parallel lines, curves and loops.
   */
  edgeAt(x, y, tolerance) {
    const p = { x, y };
    const t2 = tolerance * tolerance;
    for (let i = this.edges.length - 1; i >= 0; i--) {
      const pts = this.edgePolyline(this.edges[i]);
      for (let k = 0; k + 1 < pts.length; k++) {
        if (distSqPointSegment(p, pts[k], pts[k + 1]) <= t2) return this.edges[i];
      }
    }
    return null;
  }

  // ---- marks (highlighter ink and its rubbings-out) --------------------------
  /**
   * Add ink: a list of world points (one point = a dot) and its style.
   * style = { kind: 'pen' | 'erase', color, width, opacity } — bad or missing values
   * fall back to the defaults (a translucent yellow pen stroke 14 wide).
   */
  addMark(points, style = {}) {
    const pts = (points ?? []).filter((p) => Number.isFinite(p?.x) && Number.isFinite(p?.y)).map((p) => ({ x: p.x, y: p.y }));
    if (pts.length === 0) return null;
    const kind = style.kind === 'erase' ? 'erase' : 'pen';
    const width = Number.isFinite(style.width) ? Math.min(Math.max(style.width, 1), 200) : 14;
    const mark = { id: this._nextMarkId++, kind, points: pts, width };
    if (kind === 'pen') {
      mark.color = HEX_COLOR.test(style.color) ? style.color.toLowerCase() : '#ffd43b';
      mark.opacity = Number.isFinite(style.opacity) ? Math.min(Math.max(style.opacity, 0.05), 1) : 0.4;
    }
    this.marks.push(mark);
    this._emit();
    return mark;
  }

  /** Remove the marks with these ids (unknown ids are ignored). */
  removeMarks(ids) {
    const gone = new Set(ids);
    const keep = this.marks.filter((m) => !gone.has(m.id));
    if (keep.length === this.marks.length) return;
    this.marks = keep;
    this._emit();
  }

  clearMarks() {
    if (this.marks.length === 0) return;
    this.marks = [];
    this._emit();
  }

  // ---- fills (paint-bucket faces) ------------------------------------------
  /**
   * Add a face fill. `face` is what faces.js found ({ sig, anchor }); style is
   * { color, opacity }. Returns the fill, or null if the face has no signature.
   */
  addFill(face, style = {}) {
    if (!face?.sig?.length) return null;
    const fill = {
      id: this._nextFillId++,
      color: HEX_COLOR.test(style.color) ? style.color.toLowerCase() : '#1971c2',
      opacity: Number.isFinite(style.opacity) ? Math.min(Math.max(style.opacity, 0.05), 1) : 0.35,
      sig: [...face.sig].sort((a, b) => a - b),
      anchor: { nodes: [...face.anchor.nodes], dx: face.anchor.dx, dy: face.anchor.dy },
    };
    this.fills.push(fill);
    this._emit();
    return fill;
  }

  /** Recolor a fill: patch = { color, opacity } (bad values are ignored). */
  updateFill(id, patch) {
    const f = this.fills.find((x) => x.id === id);
    if (!f) return;
    let changed = false;
    if (HEX_COLOR.test(patch.color) && patch.color.toLowerCase() !== f.color) {
      f.color = patch.color.toLowerCase();
      changed = true;
    }
    if (Number.isFinite(patch.opacity)) {
      const o = Math.min(Math.max(patch.opacity, 0.05), 1);
      if (o !== f.opacity) {
        f.opacity = o;
        changed = true;
      }
    }
    if (changed) this._emit();
  }

  removeFills(ids) {
    const gone = new Set(ids);
    const keep = this.fills.filter((f) => !gone.has(f.id));
    if (keep.length === this.fills.length) return;
    this.fills = keep;
    this._emit();
  }

  clearFills() {
    if (this.fills.length === 0) return;
    this.fills = [];
    this._emit();
  }

  // ---- connected shapes ----------------------------------------------------
  /**
   * Group the nodes into connected components ("joined objects"): two nodes are
   * in the same group if a path of edges links them; an unconnected node is a
   * group of one. Union-find: every node starts as its own group, then each edge
   * merges its two endpoints' groups.
   */
  components() {
    const parent = new Map(this.nodes.map((n) => [n.id, n.id]));
    const find = (x) => {
      while (parent.get(x) !== x) {
        parent.set(x, parent.get(parent.get(x))); // path halving keeps lookups short
        x = parent.get(x);
      }
      return x;
    };
    for (const e of this.edges) {
      const a = find(e.from);
      const b = find(e.to);
      if (a !== b) parent.set(a, b);
    }
    const groups = new Map();
    for (const n of this.nodes) {
      const root = find(n.id);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(n);
    }
    return [...groups.values()];
  }

  /**
   * The invisible box around each joined object: the smallest axis-aligned
   * rectangle containing all its circles AND every edge. (Plain edges stay inside
   * the circles' hull, but curved edges and loops bulge out of it.)
   */
  componentBounds() {
    const comps = this.components();
    const ofNode = new Map();
    const boxes = comps.map((nodes, i) => {
      const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const n of nodes) {
        ofNode.set(n.id, i);
        b.minX = Math.min(b.minX, n.x - n.radius);
        b.maxX = Math.max(b.maxX, n.x + n.radius);
        b.minY = Math.min(b.minY, n.y - n.radius);
        b.maxY = Math.max(b.maxY, n.y + n.radius);
      }
      return b;
    });
    for (const e of this.edges) {
      const b = boxes[ofNode.get(e.from)];
      for (const p of this.edgePolyline(e)) {
        b.minX = Math.min(b.minX, p.x);
        b.maxX = Math.max(b.maxX, p.x);
        b.minY = Math.min(b.minY, p.y);
        b.maxY = Math.max(b.maxY, p.y);
      }
    }
    return boxes;
  }

  /** The invisible box (see componentBounds) around the joined object that node `id` belongs to, or null. */
  boundsOfComponentWith(id) {
    const i = this.components().findIndex((nodes) => nodes.some((n) => n.id === id));
    return i < 0 ? null : this.componentBounds()[i];
  }

  // ---- snapshots (for undo / redo) -------------------------------------------
  /** A deep copy of everything that undo needs to bring back. */
  snapshot() {
    return {
      nodes: this.nodes.map((n) => ({ ...n })),
      edges: this.edges.map((e) => ({ ...e })),
      marks: this.marks.map(copyMark),
      fills: this.fills.map(copyFill),
      nextNodeId: this._nextNodeId,
      nextEdgeId: this._nextEdgeId,
      nextMarkId: this._nextMarkId,
      nextFillId: this._nextFillId,
    };
  }

  /** Replace the whole graph with a snapshot (copied again, so the snapshot stays reusable). */
  restore(snap) {
    this.nodes = snap.nodes.map((n) => ({ ...n }));
    this.edges = snap.edges.map((e) => ({ ...e }));
    this.marks = (snap.marks ?? []).map(copyMark);
    this.fills = (snap.fills ?? []).map(copyFill);
    this._nodeById = new Map(this.nodes.map((n) => [n.id, n]));
    this._edgeById = new Map(this.edges.map((e) => [e.id, e]));
    this._nextNodeId = snap.nextNodeId;
    this._nextEdgeId = snap.nextEdgeId;
    this._nextMarkId = snap.nextMarkId ?? 1;
    this._nextFillId = snap.nextFillId ?? 1;
    this._emit();
  }

  // ---- deletion ------------------------------------------------------------
  /**
   * Remove nodes and/or edges as ONE change (one redraw, and later one undo step).
   * Removing a node also removes every edge attached to it; otherwise those
   * edges would point at nodes that no longer exist.
   */
  remove({ nodeIds = [], edgeIds = [] }) {
    const nodeSet = new Set(nodeIds);
    const edgeSet = new Set(edgeIds);
    if (nodeSet.size === 0 && edgeSet.size === 0) return;
    const keep = [];
    for (const e of this.edges) {
      if (edgeSet.has(e.id) || nodeSet.has(e.from) || nodeSet.has(e.to)) this._edgeById.delete(e.id);
      else keep.push(e);
    }
    this.edges = keep;
    this.nodes = this.nodes.filter((n) => !nodeSet.has(n.id));
    for (const id of nodeSet) this._nodeById.delete(id);
    this._emit();
  }
}
