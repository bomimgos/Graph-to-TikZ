// Eraser (E), in the floating cell: wipes highlighter ink. It never touches nodes,
// lines or face fills (those are Trim's business). Two modes, chosen in the flyout:
//
//   * Stroke   — every highlighter stroke the eraser touches is deleted WHOLE, at
//                once, as you drag over it.
//   * Standard — like a real eraser: only the ink under it is rubbed away, leaving
//                the rest of each stroke.
//
// How standard mode erases exactly the ink under it: the swipe is stored as an
// 'erase' mark, and the renderer paints all ink, in order, on its own layer, with
// erase marks punching holes (canvas 'destination-out') through the ink made
// BEFORE them. So later ink draws over an erased spot normally, the cut edges are
// as round and clean as the eraser, and undo simply removes the erase mark. A
// swipe that touched no ink records no erase mark.
//
// Either way, one press-drag-release is one undo step. The eraser's size (its
// diameter, in world units so it matches highlighter thicknesses) is set in the
// flyout; a ring follows the cursor to show it.

import { distSqPointSegment, segmentDistSq } from '../geometry.js';

const state = { pos: null, active: false, mode: 'standard', points: [], touchedInk: false, last: null, ui: null };

/** Does pen mark m come within `reach` of the segment a-b? */
function markTouches(m, a, b, reach) {
  const r = reach + m.width / 2; // the ink is wide: touching its edge counts
  const pts = m.points;
  if (pts.length === 1) return distSqPointSegment(pts[0], a, b) <= r * r;
  for (let k = 0; k + 1 < pts.length; k++) if (segmentDistSq(a, b, pts[k], pts[k + 1]) <= r * r) return true;
  return false;
}

/** Erase along the segment a→b (one step of a swipe). */
function eraseAlong(ctx, a, b) {
  const { graph } = ctx;
  const r = ctx.ui.eraser.size / 2;
  const pens = graph.marks.filter((m) => m.kind !== 'erase');
  if (state.mode === 'stroke') {
    // Delete at once, so you can see what you've erased as you go.
    const markIds = pens.filter((m) => markTouches(m, a, b, r)).map((m) => m.id);
    graph.removeMarks(markIds);
  } else if (!state.touchedInk && pens.some((m) => markTouches(m, a, b, r))) {
    // The rubbing-out itself is shown by the preview and committed on release.
    state.touchedInk = true;
  }
}

export const eraserTool = {
  id: 'eraser',
  label: 'Eraser',
  key: 'e',
  dock: true, // lives in the floating cell, not the top toolbar
  title: 'Eraser (E): wipes highlighter ink, never nodes, lines or fills. Stroke mode deletes whole strokes; Standard rubs away just what is under it.',
  cursor: 'none', // the size ring is the cursor

  pointerDown(ctx, p) {
    state.pos = p;
    state.ui = ctx.ui;
    state.active = true;
    state.mode = ctx.ui.eraser.mode;
    state.points = [{ x: p.x, y: p.y }];
    state.touchedInk = false;
    state.last = p;
    if (state.mode === 'stroke') ctx.history.begin(); // everything deleted during the swipe = one step
    eraseAlong(ctx, p, p);
    ctx.requestRedraw();
  },

  pointerMove(ctx, p) {
    state.pos = p;
    state.ui = ctx.ui;
    if (state.active) {
      eraseAlong(ctx, state.last, p);
      state.last = p;
      const lastPt = state.points[state.points.length - 1];
      if (Math.hypot(p.x - lastPt.x, p.y - lastPt.y) * ctx.view.scale >= 2) state.points.push({ x: p.x, y: p.y });
    }
    ctx.requestRedraw();
  },

  pointerUp(ctx) {
    if (!state.active) return;
    state.active = false;
    if (state.mode === 'stroke') ctx.history.end();
    else if (state.touchedInk) {
      const points = state.points;
      const width = ctx.ui.eraser.size;
      ctx.history.run(() => ctx.graph.addMark(points, { kind: 'erase', width }));
    }
    state.points = [];
    ctx.requestRedraw();
  },

  pointerLeave(ctx) {
    state.pos = null;
    ctx.requestRedraw();
  },

  // Escape, or another tool picked. A stroke-mode swipe keeps what it already
  // deleted (one undo step); a standard-mode swipe is abandoned.
  cancel(ctx) {
    if (state.active && state.mode === 'stroke') ctx.history.end();
    state.active = false;
    state.points = [];
    state.pos = null;
    ctx.requestRedraw();
  },

  overlay() {
    const o = {};
    const size = state.ui?.eraser.size ?? 24;
    if (state.pos) o.eraserRing = { x: state.pos.x, y: state.pos.y, r: size / 2 };
    if (state.active && state.mode === 'standard') o.erasePreview = { kind: 'erase', points: state.points, width: size };
    return Object.keys(o).length ? o : null;
  },
};
