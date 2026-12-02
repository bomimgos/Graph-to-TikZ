// Lasso tool: the main pointer tool.
//
//   * Drag on EMPTY space: draw a free-form loop. On release, every node whose
//     CENTER is inside the loop — and every line BOTH of whose ends are inside —
//     becomes the selection, and the properties window opens for all of it. A loop
//     around nothing (or a plain click) clears the selection.
//   * Click (no real drag) on a LINE: select it (its bend handle appears) and open the
//     label popup on it.
//   * Drag on a NODE: move it. If the node is part of the selection, the whole
//     selection moves together. (`movesNodes` below tells input.js to do this.)
//
// The selection survives switching tools; Escape (or clicking empty space with
// this tool) clears it.

import { pointInPolygon } from '../geometry.js';
import { theme } from '../theme.js';

const CLICK_SLOP_PX = 4; // a press that travels less than this (screen pixels) is a click

const state = { active: false, path: [] };

function reset() {
  state.active = false;
  state.path = [];
}

export const lassoTool = {
  id: 'lasso',
  label: 'Lasso',
  key: 'v',
  cursor: 'crosshair',
  movesNodes: true, // left-drag starting on a node moves it instead of starting a loop

  pointerDown({ requestRedraw }, p) {
    state.active = true;
    state.path = [p];
    requestRedraw();
  },

  pointerMove({ requestRedraw }, p) {
    if (!state.active) return;
    state.path.push(p);
    requestRedraw();
  },

  pointerUp({ graph, view, ui, labelPopup, requestRedraw }) {
    if (!state.active) return;
    const loop = state.path;
    // A press that barely moved is a click, not a loop. A click on a line selects
    // that line; a click on nothing clears the selection.
    const reach = Math.max(...loop.map((q) => Math.hypot(q.x - loop[0].x, q.y - loop[0].y))) * view.scale;
    if (loop.length < 3 || reach <= CLICK_SLOP_PX) {
      const edge = graph.edgeAt(loop[0].x, loop[0].y, theme.select.edgeHitPx / view.scale);
      if (edge) {
        ui.selectEdge(edge.id);
        labelPopup?.open(edge.id); // and offer to label it
      } else ui.clear();
    } else {
      // The loop closes itself: pointInPolygon treats the last point as joined to
      // the first. A line is caught when BOTH its ends are caught (a loop edge when
      // its one node is), so the selection is always a self-contained piece of the
      // graph: anything you then delete or restyle has no half-selected line.
      const nodeIds = new Set(graph.nodes.filter((n) => pointInPolygon(n, loop)).map((n) => n.id));
      const edgeIds = graph.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to)).map((e) => e.id);
      ui.setSelection([...nodeIds], edgeIds);
    }
    reset();
    requestRedraw();
  },

  // Abandon a loop in progress. (Does not touch the selection: Escape clears
  // that separately, see main.js.)
  cancel({ requestRedraw }) {
    reset();
    requestRedraw();
  },

  overlay: () => (state.active ? { lassoPath: state.path } : null),
};
