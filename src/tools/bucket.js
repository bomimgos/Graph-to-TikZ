// Paint bucket (F), in the floating cell: click inside a FACE of the drawing — a
// region enclosed by lines, with line crossings as corners (see faces.js) — to
// fill it with the flyout's color and opacity. Clicking a face that is already
// filled recolors it. The unbounded outer face can't be filled: the click explains
// that instead. Hovering previews the fill on the face a click would fill.
//
// Fills belong to their face: move the nodes and the fill reshapes with it. They
// are exported to TikZ, underneath the lines. Trim removes them (click inside one).

import { faceAt, faceIdentity, fillOnFace } from '../faces.js';
import { showToast } from '../toast.js';

const state = { hover: null, graph: null, ui: null }; // hover: the cursor's world point

export const bucketTool = {
  id: 'bucket',
  label: 'Paint bucket',
  key: 'f',
  dock: true, // lives in the floating cell, not the top toolbar
  title: 'Paint bucket (F): click inside a region enclosed by lines to fill it. The outside can\'t be filled. Exported to TikZ.',
  cursor: 'crosshair',

  pointerDown(ctx, p) {
    const { graph, history, ui } = ctx;
    const face = faceAt(graph, p);
    if (!face) {
      showToast('The outside can\'t be filled: click inside a region enclosed by lines');
      return;
    }
    const existing = fillOnFace(graph, face);
    history.run(() => {
      if (existing) graph.updateFill(existing.id, ui.bucket);
      else graph.addFill(faceIdentity(graph, face, p), ui.bucket);
    });
    ctx.requestRedraw();
  },

  pointerMove(ctx, p) {
    state.hover = p;
    state.graph = ctx.graph;
    state.ui = ctx.ui;
    ctx.requestRedraw();
  },

  pointerUp() {},

  pointerLeave(ctx) {
    state.hover = null;
    ctx.requestRedraw();
  },

  cancel(ctx) {
    state.hover = null;
    ctx.requestRedraw();
  },

  // The hovered face is looked up again here: the drawing may have changed under
  // a resting cursor (undo, say), and a stale outline would be misleading.
  overlay() {
    const face = state.hover && faceAt(state.graph, state.hover);
    return face ? { faceHover: face, faceHoverColor: state.ui.bucket.color, faceHoverOpacity: state.ui.bucket.opacity } : null;
  },
};
