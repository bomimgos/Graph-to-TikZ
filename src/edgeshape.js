// edgeshape.js — what an edge actually looks like as geometry. Pure math: no
// canvas, no mouse, no theme import (sizes arrive as the `layout` argument).
//
// An edge is drawn as one of four SHAPES:
//   { kind: 'line',  p0, p1 }             a straight segment
//   { kind: 'quad',  p0, c, p1 }          a quadratic curve, c = its control point
//   { kind: 'cubic', p0, c1, c2, p1 }     a cubic curve (used for loops)
//   { kind: 'multi', segs: [cubic...] }   a chain of cubics joined end to end
//                                         (used for three-point hand shapes)
//
// Where an edge goes depends on how many edges join the same two nodes. With k of
// them, number them 0..k-1 and give each a "slot offset" o = index - (k-1)/2:
//
//   k = 1            o = 0              straight
//   k = 2            o = -0.5, +0.5     two PARALLEL straight lines, side by side
//   k = 3, 4, 5      o = ..., 0, ...    a FAN of curves, bulging by o steps to one
//                                       side or the other; the middle one of an odd
//                                       count (o = 0) stays straight
//
// That is the arrangement when there is room on both sides. When one side of the pair
// is crowded (other nodes or lines in the way) the group is arranged ONE-SIDED toward
// the free side instead: the first edge stays straight, and each later one sits one
// step further out on that side (o = 0, 1, 2, ... times the free direction), so repeat
// edges arc away from the crowd. Which side is free is decided by the model, which
// passes it in as `slot.side` (0 = symmetric, +1 / -1 = that direction).
//
// An edge can also be shaped BY HAND, in one of two ways; either way it is no
// longer part of any group's automatic arrangement:
//   * `edge.curve = { along, perp }`: where the MIDDLE of the curve sits, as a
//     distance along the chord and a distance sideways from it, measured from the
//     chord's midpoint (see chordFrame). One handle, a quadratic curve.
//   * `edge.curve = { points: [{along, perp} x3], shown }`: THREE such places, and
//     the edge runs smoothly node → p1 → p2 → p3 → node (a Catmull-Rom spline:
//     each piece is a cubic whose control arms follow the direction from the
//     previous point to the next, which is what makes the pieces join without
//     corners). `shown` only says whether the handles are offered for dragging.
//
// Each edge also LANDS at its own spot on the node, o x spacing to the side of the
// node's center, instead of every edge aiming at the center. That keeps arrowheads
// from piling up where several edges arrive at the same node.
//
// "Side" must mean the same thing for every edge of the pair no matter which way
// it was drawn (a→b or b→a), or opposite-direction edges would cross instead of
// fanning out. So the sideways direction is measured from the lower-id node to
// the higher-id one.

export const DEFAULT_LAYOUT = {
  parallelSpacing: 14, // distance between neighbouring edges where they meet the nodes (2 edges: the gap between the lines)
  landFraction: 0.75, // the outermost edge of a group lands no farther from the node's center than this x its radius
  curveStep: 16, // how far each curve bulges beyond its landing points, per slot (the next is twice as far...)
  loopScale: 0.9, // size of a loop: its "unit" is node radius x this (at least 10)
  loopNeck: 0.5, // radians either side of the loop's direction where it meets the node (bigger = wider loop)
  loopSpread: 0.75, // radians: how far the loop's two sides lean apart as they leave the node (bigger = rounder)
  loopReach: 3.1, // length of the control arms, in loop units (bigger = taller loop)
  loopSpacing: 1.6, // radians between neighbouring loops on one node (squeezed together when there are 5)
};

const TAU = Math.PI * 2;

/**
 * @param {{from:number, to:number}} edge
 * @param {{id:number,x:number,y:number,radius:number}} a   the `from` node
 * @param {{id:number,x:number,y:number,radius:number}} b   the `to` node
 * @param {{index:number, count:number}} slot  this edge's place among those joining the same pair
 * @param {number} loopAngle  direction (radians) loops on this node should be centered on
 * @param {typeof DEFAULT_LAYOUT} layout
 */
export function computeShape(edge, a, b, slot, loopAngle, layout = DEFAULT_LAYOUT) {
  const L = { ...DEFAULT_LAYOUT, ...layout };
  if (edge.from === edge.to) return loopShape(a, slot, loopAngle, L);
  if (edge.curve) return manualShape(a, b, edge.curve);

  const k = slot.count;
  const side = slot.side ?? 0;
  // Slot offset: symmetric about the straight line (-1, 0, +1 ...), or one-sided
  // (0, then 1, 2 ... steps toward `side`).
  const o = side === 0 ? slot.index - (k - 1) / 2 : side * slot.index;
  if (o === 0) return { kind: 'line', p0: { x: a.x, y: a.y }, p1: { x: b.x, y: b.y } };

  const f = chordFrame(a, b);

  // Where the edge meets the nodes: `off` to the side of each node's center. The
  // spacing is capped so the outermost edge of the group still lands inside the
  // node (five edges can't be 14 apart on a node of radius 16, so they squeeze
  // together just enough to fit). A one-sided group only spreads to ONE side of
  // the center, so it may reach a bit further out than a symmetric one.
  const rMin = Math.min(a.radius, b.radius);
  const reach = side === 0 ? 2 * L.landFraction * rMin : 1.2 * L.landFraction * rMin;
  const spacing = Math.min(L.parallelSpacing, reach / (k - 1));
  const off = o * spacing;
  const p0 = { x: a.x + f.nx * off, y: a.y + f.ny * off };
  const p1 = { x: b.x + f.nx * off, y: b.y + f.ny * off };
  if (k === 2) return { kind: 'line', p0, p1 };

  // A quadratic curve's apex sits HALF as far from the chord as its control point
  // does, so push the control point out twice the wanted bulge (the bulge is
  // measured from the chord between the landing points).
  const push = 2 * o * L.curveStep;
  return {
    kind: 'quad',
    p0,
    c: { x: (p0.x + p1.x) / 2 + f.nx * push, y: (p0.y + p1.y) / 2 + f.ny * push },
    p1,
  };
}

/**
 * The chord between two nodes as a coordinate frame: its midpoint, the unit vector
 * along it (t) and the unit vector sideways from it (n). Measured from the lower-id
 * node to the higher-id one, so the same two nodes always give the same frame no
 * matter which way an edge between them points.
 */
export function chordFrame(a, b) {
  const [u, v] = a.id < b.id ? [a, b] : [b, a];
  const len = Math.hypot(v.x - u.x, v.y - u.y) || 1;
  const tx = (v.x - u.x) / len;
  const ty = (v.y - u.y) / len;
  return { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, tx, ty, nx: -ty, ny: tx };
}

/** The `curve` ({along, perp}) that makes an edge pass through the world point M at its middle. */
export function curveForMidpoint(a, b, M) {
  const f = chordFrame(a, b);
  const dx = M.x - f.mx;
  const dy = M.y - f.my;
  return { along: dx * f.tx + dy * f.ty, perp: dx * f.nx + dy * f.ny };
}

/** The world point a frame offset ({along, perp}) names (inverse of curveForMidpoint). */
export function framePoint(a, b, off) {
  const f = chordFrame(a, b);
  return { x: f.mx + off.along * f.tx + off.perp * f.nx, y: f.my + off.along * f.ty + off.perp * f.ny };
}

/**
 * A hand-shaped edge. With one offset: a quadratic curve through the two node
 * centers whose middle (t = 0.5) is exactly at the chord's midpoint moved by
 * `curve`. The midpoint of a quadratic is (p0 + 2c + p1) / 4, so solving for the
 * control point c gives c = 2M - (p0 + p1) / 2. With three offsets (curve.points):
 * a smooth spline through all three (see splineThrough).
 */
function manualShape(a, b, curve) {
  if (curve.points) {
    return splineThrough([{ x: a.x, y: a.y }, ...curve.points.map((q) => framePoint(a, b, q)), { x: b.x, y: b.y }]);
  }
  const M = framePoint(a, b, curve);
  return {
    kind: 'quad',
    p0: { x: a.x, y: a.y },
    c: { x: 2 * M.x - (a.x + b.x) / 2, y: 2 * M.y - (a.y + b.y) / 2 },
    p1: { x: b.x, y: b.y },
  };
}

/**
 * A smooth curve through all the given points: the Catmull-Rom spline, written as
 * one cubic per stretch. The control arms at each point follow the direction from
 * its previous point to its next one (with the ends doubled up), scaled by 1/6 —
 * so the curve leaves every point in the direction it will pass the next, and
 * neighbouring cubics share that direction, which is exactly what makes the seams
 * invisible. Returns a 'multi' shape.
 */
export function splineThrough(pts) {
  const at = (i) => pts[Math.max(0, Math.min(pts.length - 1, i))];
  const segs = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    segs.push({
      p0: { x: p1.x, y: p1.y },
      c1: { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 },
      c2: { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 },
      p1: { x: p2.x, y: p2.y },
    });
  }
  return { kind: 'multi', segs };
}

/**
 * A loop is a teardrop-shaped petal growing out of the node, NOT a circle (a
 * circle would be hard to tell from another node). It is ONE cubic Bézier curve
 * that starts on the node's rim a little to one side of the loop's direction
 * `theta`, ends on the rim the same distance to the other side, and in between
 * swings out and round:
 *
 *   start S = rim point at angle theta - neck        end E = rim point at theta + neck
 *   1st control point = S pushed out along direction (theta - spread)
 *   2nd control point = E pushed out along direction (theta + spread)
 *
 * The curve is pulled toward its control points, so the narrow `neck` at the node
 * and the control arms leaning apart by `spread` give a pinched base that swells
 * to a rounded end. Where several loops share a node, each gets its own theta,
 * `loopSpacing` radians apart around the base direction (never more than a full
 * turn shared out evenly). Each loop must fit inside its share of the circle, so
 * if the neck would be wider than that it is narrowed to fit, keeping the same lean.
 */
function loopShape(n, slot, baseAngle, L) {
  const r = n.radius;
  const unit = Math.max(10, r * L.loopScale);
  const arm = L.loopReach * unit;
  const step = Math.min(L.loopSpacing, TAU / slot.count);
  const neck = Math.min(L.loopNeck, step / 2 - 0.2); // always leave a gap of at least 0.4 radians between neighbours' necks
  const spread = neck + (L.loopSpread - L.loopNeck);
  const theta = baseAngle + (slot.index - (slot.count - 1) / 2) * step;
  const at = (angle, dist) => ({ x: n.x + dist * Math.cos(angle), y: n.y + dist * Math.sin(angle) });
  const push = (p, angle) => ({ x: p.x + arm * Math.cos(angle), y: p.y + arm * Math.sin(angle) });

  const S = at(theta - neck, r);
  const E = at(theta + neck, r);
  return { kind: 'cubic', p0: S, c1: push(S, theta - spread), c2: push(E, theta + spread), p1: E };
}

/**
 * The best direction for loops on a node: the middle of the widest empty angle
 * between the lines leaving it, so a loop doesn't sit on top of an edge. With
 * no lines it points up; with one line, straight away from it.
 * `angles` = directions (radians) toward the node's neighbours.
 */
export function emptiestDirection(angles) {
  if (angles.length === 0) return -Math.PI / 2;
  const sorted = [...angles].sort((p, q) => p - q);
  let bestGap = -1;
  let bestMid = 0;
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i];
    const end = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + TAU; // the last gap wraps around
    if (end - start > bestGap) {
      bestGap = end - start;
      bestMid = start + (end - start) / 2;
    }
  }
  return bestMid;
}

// ---- walking along a shape ----------------------------------------------------

/** Point at parameter t (0 = start, 1 = end). On a 'multi', t is spread evenly over the pieces. */
export function pointAt(s, t) {
  if (s.kind === 'line') return { x: s.p0.x + (s.p1.x - s.p0.x) * t, y: s.p0.y + (s.p1.y - s.p0.y) * t };
  if (s.kind === 'multi') {
    const u = Math.min(Math.max(t, 0), 1) * s.segs.length;
    const i = Math.min(Math.floor(u), s.segs.length - 1);
    return pointAt({ kind: 'cubic', ...s.segs[i] }, u - i);
  }
  const m = 1 - t;
  if (s.kind === 'quad') {
    return {
      x: m * m * s.p0.x + 2 * m * t * s.c.x + t * t * s.p1.x,
      y: m * m * s.p0.y + 2 * m * t * s.c.y + t * t * s.p1.y,
    };
  }
  return {
    x: m * m * m * s.p0.x + 3 * m * m * t * s.c1.x + 3 * m * t * t * s.c2.x + t * t * t * s.p1.x,
    y: m * m * m * s.p0.y + 3 * m * m * t * s.c1.y + 3 * m * t * t * s.c2.y + t * t * t * s.p1.y,
  };
}

/** The shape as a chain of short straight pieces (for hit-testing and bounding boxes). */
export function shapePoints(s, steps = 24) {
  if (s.kind === 'line') return [s.p0, s.p1];
  if (s.kind === 'multi') steps = Math.max(steps, 12 * s.segs.length); // every piece deserves its share
  const pts = [];
  for (let i = 0; i <= steps; i++) pts.push(pointAt(s, i / steps));
  return pts;
}

const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);

/**
 * The parameter t (0..1) at which the shape first comes within `reach` of the end
 * node's center: where an arrow's tip belongs. Found by bisection: the shape starts far
 * from that center and finishes near it, so the distance crosses `reach` exactly once.
 * (A loop starts and ends ON the rim, so for it, and for shapes that start inside the
 * rim, the answer is simply 1: the end point.)
 */
export function tipParameter(s, endNode, reach) {
  const farEnough = (t) => dist(pointAt(s, t), endNode) >= reach;
  if (!farEnough(0)) return 1;
  let lo = 0; // always "far enough"
  let hi = 1; // always "too close"
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (farEnough(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * The first part of a shape, from t = 0 to t = `t`, as a shape of the same kind.
 * (de Casteljau: repeatedly take the point `t` of the way along each stretch between
 * control points; the points met on the way are the control points of the part.)
 * The part is the same curve, just shorter: its own parameter s corresponds to t * s
 * on the original.
 */
export function splitShape(s, t) {
  if (s.kind === 'multi') {
    // Whole pieces up to where t falls, plus the first part of the piece it falls in.
    const u = Math.min(Math.max(t, 0), 1) * s.segs.length;
    const i = Math.min(Math.floor(u), s.segs.length - 1);
    const partial = splitShape({ kind: 'cubic', ...s.segs[i] }, u - i);
    const segs = [...s.segs.slice(0, i), { p0: partial.p0, c1: partial.c1, c2: partial.c2, p1: partial.p1 }];
    return { kind: 'multi', segs };
  }
  const lerp = (p, q) => ({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
  if (s.kind === 'line') return { kind: 'line', p0: s.p0, p1: lerp(s.p0, s.p1) };
  if (s.kind === 'quad') {
    const a = lerp(s.p0, s.c);
    const b = lerp(s.c, s.p1);
    return { kind: 'quad', p0: s.p0, c: a, p1: lerp(a, b) };
  }
  const a = lerp(s.p0, s.c1);
  const b = lerp(s.c1, s.c2);
  const c = lerp(s.c2, s.p1);
  const ab = lerp(a, b);
  const bc = lerp(b, c);
  return { kind: 'cubic', p0: s.p0, c1: a, c2: ab, p1: lerp(ab, bc) };
}

/**
 * Where an edge's label is drawn: { x, y, angle }. The text is centered on (x, y)
 * and turned by `angle` (radians), so it runs ALONG the edge, like TikZ's
 * `node[midway, sloped, above]`.
 *
 *   * It sits by the middle of the edge (t = 0.5), turned to follow the edge's
 *     direction there, and never upside down: the direction is flipped when the
 *     edge points leftward, so text always reads left to right (a vertical edge
 *     reads bottom to top).
 *   * It is pushed `offset` away from the edge, to one side. "Above" (the side that
 *     is up when the text is level) unless something else is crowding that side:
 *       - an edge with siblings (others between the same two nodes) goes to the side
 *         AWAY from them: of two parallel lines the upper one's label goes up and the
 *         lower one's goes down, so labels never fall in the gap between the lines;
 *       - a loop (`awayFrom` = its node) goes outward, away from the node.
 *
 * @param shape   the edge's shape (line | quad | cubic)
 * @param others  middle points of the sibling edges
 * @param awayFrom  for a loop: the node it grows from
 */
export function labelPlacement(shape, { others = [], awayFrom = null, offset }) {
  const m = pointAt(shape, 0.5);
  const a = pointAt(shape, 0.45);
  const b = pointAt(shape, 0.55);
  let tx = b.x - a.x;
  let ty = b.y - a.y;
  const len = Math.hypot(tx, ty) || 1;
  tx /= len;
  ty /= len;
  if (tx < -1e-9 || (Math.abs(tx) <= 1e-9 && ty > 0)) {
    tx = -tx;
    ty = -ty;
  }
  // (ty, -tx) is the direction "up" for text running along (tx, ty): for a level
  // edge, tx = 1 and ty = 0 give (0, -1), which is up the screen.
  const up = { x: ty, y: -tx };
  let side = 1;
  if (awayFrom) {
    side = (m.x - awayFrom.x) * up.x + (m.y - awayFrom.y) * up.y >= 0 ? 1 : -1;
  } else {
    let towardSiblings = 0;
    for (const o of others) towardSiblings += (o.x - m.x) * up.x + (o.y - m.y) * up.y;
    if (towardSiblings > 0.5) side = -1; // the siblings are above: go below
  }
  // `side` is +1 when the label is on the "above" side of the text, -1 when below it.
  return { x: m.x + side * up.x * offset, y: m.y + side * up.y * offset, angle: Math.atan2(ty, tx), side };
}

/**
 * Where an arrowhead goes. Returns { x, y, dir }: the TIP, and the unit vector
 * the arrow points along.
 *
 * THE TIP should touch the end node's circle (distance `reach` from its center).
 * For a curve or an offset line that is not simply "the end point minus a radius",
 * so it is found by bisection: the shape starts far from that center and finishes
 * near it, so the distance crosses `reach` exactly once. (A loop starts and ends
 * ON the rim, so its tip is simply its end.)
 *
 * THE DIRECTION. A triangle is straight but the edge may curve under it. Using the
 * tangent at the tip would aim the arrow off the curve, so that it looks detached
 * from its line. Instead find the spot on the curve `length` back from the tip (the
 * middle of the arrowhead's base) and aim from there to the tip; the base then
 * sits ON the curve. On a straight line this is the line's own direction.
 */
/**
 * Where a directed edge's arrowhead goes: centered on the MIDDLE of the edge,
 * measured along the curve (half its length from either end — on a lopsided bend
 * that is not the same as t = 0.5), pointing the way the edge runs (from → to).
 * The direction is taken across the arrowhead's own length (from half a head
 * before the middle to half a head after), so on a curve the head lies along the
 * bend instead of sticking out from one tangent. Returns { x, y, dir }.
 */
export function arrowAtMiddle(s, length) {
  const pts = shapePoints(s, 96);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const at = (d) => {
    d = Math.min(Math.max(d, 0), total);
    let i = 1;
    while (i < pts.length - 1 && cum[i] < d) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const f = (d - cum[i - 1]) / seg;
    return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * f, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * f };
  };
  const mid = at(total / 2);
  const a = at(total / 2 - length / 2);
  const b = at(total / 2 + length / 2);
  const d = dist(a, b);
  return { x: mid.x, y: mid.y, dir: d > 1e-9 ? { x: (b.x - a.x) / d, y: (b.y - a.y) / d } : { x: 1, y: 0 } };
}

/**
 * The three corners of a directed edge's arrowhead (tip first): a triangle
 * `length` long and `width` wide, centered on the edge's middle (arrowAtMiddle).
 * With u = the direction of travel and p = u turned a quarter turn, the tip is
 * half a length ahead of the middle, and the two back corners half a length
 * behind it, pushed out sideways by ±width/2.
 */
export function midArrowCorners(s, length, width) {
  const m = arrowAtMiddle(s, length);
  const { x: ux, y: uy } = m.dir;
  const h = length / 2;
  const W = width / 2;
  return [
    { x: m.x + ux * h, y: m.y + uy * h },
    { x: m.x - ux * h + uy * W, y: m.y - uy * h - ux * W },
    { x: m.x - ux * h - uy * W, y: m.y - uy * h + ux * W },
  ];
}

export function arrowAtEnd(s, endNode, reach, length) {
  const tTip = tipParameter(s, endNode, reach);
  const tip = pointAt(s, tTip);

  // Walk back until the curve is `length` away from the tip, then refine.
  let hi = tTip; // too close to the tip (distance < length)
  let lo = tTip;
  while (lo > 0 && dist(pointAt(s, lo), tip) < length) {
    hi = lo;
    lo = Math.max(0, lo - 0.01);
  }
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    if (dist(pointAt(s, mid), tip) >= length) lo = mid;
    else hi = mid;
  }
  const base = pointAt(s, lo);
  const d = dist(tip, base) || 1;
  return { x: tip.x, y: tip.y, dir: { x: (tip.x - base.x) / d, y: (tip.y - base.y) / d } };
}
