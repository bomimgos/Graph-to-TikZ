// geometry.js — small, pure math helpers for hit-testing. Points are {x, y}.

/**
 * Squared distance from point p to the SEGMENT a–b (not the infinite line).
 * Idea: project p onto the line through a and b, clamp that projection to the
 * segment's ends (t between 0 and 1), then measure to the clamped point.
 * Works for zero-length segments too (a === b), which covers a plain click.
 */
export function distSqPointSegment(p, a, b) {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  let t = len2 === 0 ? 0 : ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  const dx = p.x - (a.x + t * abx);
  const dy = p.y - (a.y + t * aby);
  return dx * dx + dy * dy;
}

// Sign tells which side of the line a→b the point c lies on (0 = on the line).
function orient(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

// Two segments cross in their interiors when each one's endpoints lie on
// opposite sides of the other one. (Merely touching at an end doesn't count.)
export function segmentsCross(a, b, c, d) {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/**
 * Squared shortest distance between segment a–b and segment c–d.
 * If they cross it is 0; otherwise the closest approach always involves an
 * endpoint of one of them, so checking the four endpoint-to-segment distances
 * is enough. This is what lets a fast swipe (whose sampled mouse positions
 * jump over an edge) still be detected: we test the whole segment between
 * two samples, not just the samples.
 */
export function segmentDistSq(a, b, c, d) {
  if (segmentsCross(a, b, c, d)) return 0;
  return Math.min(
    distSqPointSegment(a, c, d),
    distSqPointSegment(b, c, d),
    distSqPointSegment(c, a, b),
    distSqPointSegment(d, a, b)
  );
}

/**
 * Is point p inside the polygon `poly` (an array of points, closed implicitly)?
 * Even-odd rule: shoot a ray from p straight to the right and count how many
 * polygon sides it crosses. An odd count means p is inside. This handles any
 * shape, including a hand-drawn lasso that is wobbly or non-convex (an "L"),
 * because a ray leaving a notch crosses an even number of sides.
 */
export function pointInPolygon(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    // Does this side straddle the ray's height, and is the crossing to the right of p?
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
