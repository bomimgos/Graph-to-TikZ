// Node tool: click empty space to drop a node.
//
// Every tool is a plain object with this shape (add a new tool = add one object
// and list it in tools/index.js):
//   id, label, key (keyboard shortcut), cursor
//   pointerDown(ctx, p) / pointerMove(ctx, p) / pointerUp(ctx, p)
//   cancel(ctx)            abandon any half-finished gesture (also bound to Escape)
//   overlay()              transient state for the renderer (not part of the model)
//
// ctx = { graph, view, ui, canvas, requestRedraw }      p = { x, y } in WORLD coordinates

import { theme } from '../theme.js';

export const nodeTool = {
  id: 'node',
  label: 'Node',
  key: 'n',
  cursor: 'crosshair',
  movesNodes: true, // left-drag starting ON a node moves it; clicking empty space places a node

  pointerDown({ graph, history }, p) {
    // padding = the new node's radius means "refuse if the new circle would
    // overlap an existing one" (two circles overlap when their centers are
    // closer than the sum of their radii).
    if (graph.nodeAt(p.x, p.y, theme.node.radius)) return;
    history.run(() => graph.addNode(p.x, p.y)); // one undo step
  },
  pointerMove() {},
  pointerUp() {},
  cancel() {},
  overlay: () => null,
};
