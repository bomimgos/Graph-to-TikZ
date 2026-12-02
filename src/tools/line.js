// Line tool: press on a node, drag to another node, release to link them.
// The "Line (L) ▾" menu chooses how NEW lines look: dotted and/or directed, and
// "Loop", which makes a plain click on a node add a loop on it.
//
// Right after a line (or loop) is drawn, the label popup opens on it (type to
// label it, or ignore it). Clicking an EXISTING line (press and release on it,
// away from any node) selects it and opens the popup there too.
//
// Several lines may join the same two nodes (up to the model's cap), and a node
// may carry several loops; see edgeshape.js for how they are drawn.

import { theme } from '../theme.js';

const CLICK_SLOP_PX = 4; // a press that travels less than this (screen pixels) is a click

// lineClick: set when the press landed on an existing line (not on a node):
// { id, x, y } with the press position in SCREEN pixels. Cleared if the mouse moves too far.
const state = { dragFrom: null, dragTo: null, hoverTarget: null, lineClick: null };

function reset() {
  state.dragFrom = null;
  state.dragTo = null;
  state.hoverTarget = null;
  state.lineClick = null;
}

/**
 * Which node would releasing at `p` link to, if any? Another node, if the pair
 * still has room; the SAME node only in Loop mode (a loop), if it has room.
 */
function targetAt({ graph, ui }, p) {
  const n = graph.nodeAt(p.x, p.y);
  if (!n) return null;
  if (n.id !== state.dragFrom) return graph.canAddEdge(state.dragFrom, n.id) ? n.id : null;
  return ui.lineStyle.loop && graph.canAddEdge(n.id, n.id) ? n.id : null;
}

export const lineTool = {
  id: 'line',
  label: 'Line',
  key: 'l',
  cursor: 'crosshair',

  pointerDown({ graph, view, requestRedraw }, p) {
    const n = graph.nodeAt(p.x, p.y);
    if (!n) {
      // A line is only DRAWN from a node, but pressing on an existing line may be a click on it.
      const edge = graph.edgeAt(p.x, p.y, theme.select.edgeHitPx / view.scale);
      state.lineClick = edge ? { id: edge.id, ...view.worldToScreen(p) } : null;
      return;
    }
    state.dragFrom = n.id;
    state.dragTo = p;
    state.hoverTarget = null;
    requestRedraw();
  },

  pointerMove(ctx, p) {
    if (state.lineClick) {
      const s = ctx.view.worldToScreen(p);
      if (Math.hypot(s.x - state.lineClick.x, s.y - state.lineClick.y) > CLICK_SLOP_PX) state.lineClick = null; // it is a drag, not a click
    }
    if (state.dragFrom == null) return;
    state.dragTo = p;
    // Only highlight a target if linking to it is actually allowed.
    state.hoverTarget = targetAt(ctx, p);
    ctx.requestRedraw();
  },

  pointerUp(ctx, p) {
    const { graph, history, ui, labelPopup, requestRedraw } = ctx;
    if (state.lineClick) {
      ui.selectEdge(state.lineClick.id);
      labelPopup?.open(state.lineClick.id);
    }
    if (state.dragFrom != null) {
      // Decide from where the mouse is NOW, not from the last move event: a plain
      // click (down and up on the same node) may never have produced a move.
      const target = targetAt(ctx, p);
      if (target != null) {
        const from = state.dragFrom;
        // The new line looks the way the menu says; a directed line points from
        // where the drag started to where it ended (for a loop, back to itself).
        const style = { lineType: ui.lineStyle.dotted ? 'dotted' : 'solid', directed: ui.lineStyle.directed };
        if (labelPopup) {
          // The popup then joins this undo step, so the line and its label undo together.
          history.begin();
          const edge = graph.addEdge(from, target, style);
          if (edge) labelPopup.open(edge.id);
          else history.end();
        } else {
          history.run(() => graph.addEdge(from, target, style)); // one undo step
        }
      }
    }
    reset();
    requestRedraw();
  },

  cancel({ requestRedraw }) {
    reset();
    requestRedraw();
  },

  overlay: () => (state.dragFrom != null ? state : null),
};
