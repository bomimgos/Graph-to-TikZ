// Laser pointer (P), in the floating cell: a glowing red dot follows the cursor.
// Holding the button draws a continuous line that stays fully visible for as long
// as the button is down; when it lifts, the line lingers a moment and then fades
// out slowly as a whole (theme.laser.holdMs, fadeMs). Several lines can be fading
// at once. Purely transient: it never touches the model and records no undo step.

import { theme } from '../theme.js';

const MIN_STEP_PX = 1.5; // skip mouse moves smaller than this (screen px)

// pos: where the dot is (world coords), null when the cursor is off the canvas
// lines: [{ points, liftedAt }] — liftedAt is null while the button is still down
const state = { pos: null, lines: [], current: null, redraw: null };

/** How visible a line is now: 1 while held and for holdMs after, then easing to 0. */
function alphaOf(line, now) {
  if (line.liftedAt == null) return 1;
  const t = (now - line.liftedAt - theme.laser.holdMs) / theme.laser.fadeMs;
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  return 1 - t * t * (3 - 2 * t); // smoothstep: starts and ends gently
}

export const laserTool = {
  id: 'laser',
  label: 'Laser pointer',
  key: 'p',
  dock: true, // lives in the floating cell, not the top toolbar
  title: 'Laser pointer (P): a glowing dot follows the cursor; hold the button to draw a line that fades out after you let go. Changes nothing.',
  cursor: 'none', // the glowing dot IS the cursor

  pointerDown(ctx, p) {
    state.pos = p;
    state.redraw = ctx.requestRedraw;
    state.current = { points: [{ x: p.x, y: p.y }], liftedAt: null };
    state.lines.push(state.current);
    ctx.requestRedraw();
  },

  pointerMove(ctx, p) {
    state.pos = p;
    state.redraw = ctx.requestRedraw;
    const line = state.current;
    if (line) {
      const last = line.points[line.points.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) * ctx.view.scale >= MIN_STEP_PX) line.points.push({ x: p.x, y: p.y });
    }
    ctx.requestRedraw();
  },

  pointerUp(ctx) {
    if (state.current) state.current.liftedAt = performance.now();
    state.current = null;
    ctx.requestRedraw(); // the line now lingers and fades on its own (see overlay)
  },

  pointerLeave(ctx) {
    state.pos = null;
    ctx.requestRedraw();
  },

  cancel(ctx) {
    state.pos = null;
    state.lines = [];
    state.current = null;
    ctx.requestRedraw();
  },

  overlay() {
    const now = performance.now();
    state.lines = state.lines.filter((l) => alphaOf(l, now) > 0);
    if (state.lines.some((l) => l.liftedAt != null)) state.redraw?.(); // keep fading even while the mouse rests
    if (state.pos == null && state.lines.length === 0) return null;
    return {
      laserDot: state.pos,
      laserLines: state.lines.map((l) => ({ points: l.points, alpha: alphaOf(l, now) })),
    };
  },
};
