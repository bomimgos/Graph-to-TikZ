// Trim tool: press and drag across nodes and edges and they are deleted the moment
// the swipe touches them. A plain click deletes whatever is under the cursor.
// Deleting a node takes its edges with it. (Highlighter ink is the Eraser's
// business; Trim leaves it alone.)
//
// Face fills (paint bucket) are deleted by clicking or swiping inside them — but
// only by a swipe that cuts NO node or line. A swipe that cuts a line runs through
// the fills on both sides of it, and those should survive the cut (they spread into
// the merged region). So fills the swipe passes over are only hidden while it is
// going on, then deleted on release if nothing else was cut; the moment the swipe
// cuts something, they come back.
//
// The whole swipe is ONE undo step, however many things it cut: history.begin()
// when the button goes down, history.end() when it comes up. (Escape, or
// switching tools, ends the swipe early; what was already cut stays cut, and
// Ctrl+Z brings it back.)
//
// The swipe is drawn as a snake (see theme.trim and Renderer): every mouse position
// is remembered with the time it happened, and a position is forgotten `tailMs`
// later. So the tail follows the cursor, shrinks on its own when the cursor slows or
// stops, and carries on shrinking after the button is released. While any tail
// is left the tool keeps asking for redraws; when it is gone the asking stops.
//
// Why test segments, not points? The mouse is only sampled every few ms, so a
// fast swipe jumps over thin edges. We test the whole straight segment between
// consecutive samples against each node and edge (see geometry.js).
//
// Two details keep a swipe predictable.
//   * Everything one segment touches is found BEFORE anything is deleted, then
//     deleted together.
//   * Edges are tested where they were drawn when the button went DOWN. Edges
//     rearrange themselves as others between the same two nodes disappear (cut one
//     of two parallel lines and the other slides to the middle). Testing the new
//     position would make the same swipe cut the survivor as well, just because it
//     moved under the pen. So a stab across ONE parallel line cuts only that line,
//     while a swipe straight across both still cuts both.

import { theme } from '../theme.js';
import { distSqPointSegment, segmentDistSq } from '../geometry.js';
import { resolveFills, inFace } from '../faces.js';

const MAX_TRAIL_POINTS = 400;

// last: the previous mouse position (the start of the next segment to test)
// trail: [{ x, y, t }] positions still on screen, oldest first (t = performance.now())
const state = { active: false, last: null, trail: [], lines: [], redraw: null, cut: false, fills: new Set() };

function reset() {
  state.active = false;
  state.last = null;
  state.trail = [];
  state.lines = [];
  state.redraw = null;
  state.cut = false;
  state.fills = new Set();
}

function addToTrail(p) {
  state.trail.push({ x: p.x, y: p.y, t: performance.now() });
  if (state.trail.length > MAX_TRAIL_POINTS) state.trail.shift();
}

/** Forget the parts of the tail that have outlived theme.trim.tailMs. */
function pruneTrail(now) {
  const life = theme.trim.tailMs;
  let k = 0;
  while (k < state.trail.length && now - state.trail[k].t > life) k++;
  if (k > 0) state.trail.splice(0, k);
}

// Delete every node and edge touched by the swipe segment a→b.
function cutAlong({ graph, view }, a, b) {
  // Tolerance is defined in screen pixels, so divide by zoom to get world units;
  // otherwise edges would get harder to hit as you zoom out.
  const tol = theme.trim.hitTolerancePx / view.scale;
  const nodeIds = [];
  const edgeIds = [];
  for (const n of graph.nodes) {
    const r = n.radius + tol; // each node has its own radius
    if (distSqPointSegment(n, a, b) <= r * r) nodeIds.push(n.id);
  }
  for (const { id, pts } of state.lines) {
    if (!graph.getEdge(id)) continue; // already cut
    // Test against the edge's real shape (a chain of short pieces), so swipes catch
    // parallel lines, curves and loops, and can catch just ONE of several edges.
    for (let k = 0; k + 1 < pts.length; k++) {
      if (segmentDistSq(a, b, pts[k], pts[k + 1]) <= tol * tol) {
        edgeIds.push(id);
        break;
      }
    }
  }
  if (nodeIds.length || edgeIds.length) {
    graph.remove({ nodeIds, edgeIds });
    state.cut = true; // from now on this swipe spares fills
  } else if (!state.cut && graph.fills.length) {
    // Fills under this piece of the swipe (sampled every few pixels along it).
    const step = 4 / view.scale;
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
    for (const [id, face] of resolveFills(graph)) {
      if (state.fills.has(id)) continue;
      for (let i = 0; i <= n; i++) {
        if (inFace({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }, face)) {
          state.fills.add(id);
          break;
        }
      }
    }
  }
}

export const trimTool = {
  id: 'trim',
  label: 'Trim',
  key: 't',
  cursor: 'crosshair',

  pointerDown(ctx, p) {
    reset();
    state.active = true;
    state.last = p;
    state.redraw = ctx.requestRedraw;
    addToTrail(p);
    state.lines = ctx.graph.edges.map((e) => ({ id: e.id, pts: ctx.graph.edgePolyline(e) }));
    ctx.history.begin();
    cutAlong(ctx, p, p); // zero-length segment: handles a plain click
    ctx.requestRedraw();
  },

  pointerMove(ctx, p) {
    if (!state.active) return;
    cutAlong(ctx, state.last, p);
    state.last = p;
    addToTrail(p);
    ctx.requestRedraw();
  },

  pointerUp({ graph, history, requestRedraw }) {
    if (!state.active) return;
    if (!state.cut && state.fills.size) graph.removeFills([...state.fills]); // part of the swipe's undo step
    state.fills = new Set();
    history.end();
    // The swipe is over, but its tail stays until it has shrunk away (overlay() below).
    state.active = false;
    state.last = null;
    state.lines = [];
    requestRedraw();
  },

  // Escape, or another tool picked: the swipe ends and the tail is gone at once.
  cancel({ history, requestRedraw }) {
    if (state.active) history.end();
    reset();
    requestRedraw();
  },

  // Called before every frame. Drops what has expired; while anything is left, asks for
  // the next frame so the tail keeps shrinking even if the mouse is not moving.
  overlay() {
    pruneTrail(performance.now());
    if (state.trail.length === 0) return null;
    state.redraw?.();
    // Fills about to go are hidden already (and reappear if the swipe cuts something).
    return { trimPath: state.trail, hiddenFills: state.active && !state.cut ? state.fills : null };
  },
};
