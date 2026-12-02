// actions.js — one-shot commands (as opposed to tools, which change what the mouse
// does). Each is { id, label, title, key?, run(ctx) }; run may be async.
// ctx = { graph, view, ui, history, canvas, requestRedraw }
// Every action that changes the graph goes through history.run, so it is one undo step.
//
//   exportAction  the "Copy as TikZ" button, left of Undo
//   actions       the small square toolbar buttons, in the order they appear. Each also
//                 has `glyph` (the letter drawn on its button, until real icons exist),
//                 `title` (the hover tooltip) and may be `disabled` (a placeholder for
//                 something not built yet) or `end` (pushed to the right edge of the bar).
//   graphActions  the premade graphs: one dropdown in the toolbar, plus keybinds
//   deleteSelection  what Backspace / Delete do
//   selectAll        what Cmd/Ctrl+A does

import { askNumbers, showText } from './dialog.js';
import { copyText } from './clipboard.js';
import { showToast } from './toast.js';
import { graphToTikz } from './tikz.js';
import { snapNodesToGrid } from './grid.js';
import { addCompleteGraph, addCompleteBipartite, addCycle, MAX_GENERATED } from './generators.js';
import { beautifyPositions } from './layout.js';

/**
 * Ask for numbers, then build a graph in free space near the middle of the
 * visible area (the generators keep clear of everything already on the canvas),
 * and scroll/zoom out if needed so the new graph is fully on screen.
 */
async function generate(ctx, { title, fields, build }) {
  const values = await askNumbers({ title, fields });
  if (!values) return;

  const { graph, view, canvas, history } = ctx;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  const preferred = view.screenToWorld({ x: w / 2, y: h / 2 });
  let ids = [];
  history.run(() => {
    ids = build(values, preferred);
  });

  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const id of ids) {
    const n = graph.getNode(id);
    bounds.minX = Math.min(bounds.minX, n.x - n.radius);
    bounds.maxX = Math.max(bounds.maxX, n.x + n.radius);
    bounds.minY = Math.min(bounds.minY, n.y - n.radius);
    bounds.maxY = Math.max(bounds.maxY, n.y + n.radius);
  }
  view.reveal(bounds, w, h, 40);
  ctx.requestRedraw();
}

/**
 * Number the nodes again from 1, top of the canvas first. Only nodes whose label is
 * a whole number take part (a label typed by hand, like "A", is left alone), and
 * they are renumbered 1..k among themselves. Nodes at the same height go left to
 * right. "Same height" means the same whole number of world units, so two nodes a
 * fraction of a pixel apart (from rounding in a generated graph) count as level.
 */
export function renumberNodes(graph) {
  const numbered = graph.nodes.filter((n) => /^[0-9]+$/.test(n.label));
  numbered.sort((a, b) => Math.round(a.y) - Math.round(b.y) || a.x - b.x || a.id - b.id);
  graph.batch(() => numbered.forEach((n, i) => graph.updateNode(n.id, { label: String(i + 1) })));
}

/** Delete the selected nodes (with their edges) and the selected edges. */
export function deleteSelection({ graph, ui, history }) {
  const nodeIds = [...ui.group];
  const edgeIds = [...ui.edges];
  if (nodeIds.length === 0 && edgeIds.length === 0) return;
  history.run(() => graph.remove({ nodeIds, edgeIds }));
}

/** Select every node and every edge. */
export function selectAll({ graph, ui }) {
  ui.setSelection(
    graph.nodes.map((n) => n.id),
    graph.edges.map((e) => e.id)
  );
}

/**
 * The button left of Undo: put the drawing on the clipboard as TikZ (see tikz.js).
 * If the browser will not let the page use the clipboard, show the code in a box to
 * copy by hand instead.
 */
export const exportAction = {
  id: 'export',
  label: 'Copy as TikZ',
  glyph: 'C',
  title: 'Copy as TikZ: put the drawing on the clipboard as a tikzpicture (just the code, no comments)',
  async run({ graph }) {
    const text = graphToTikz(graph);
    if (!text) return showToast('Nothing to copy yet: the canvas is empty');
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (await copyText(text)) {
      showToast(`TikZ copied: ${plural(graph.nodes.length, 'node')}, ${plural(graph.edges.length, 'edge')}`);
    } else {
      await showText({
        title: 'Copy as TikZ',
        message: 'The browser would not let this page use the clipboard. The code is selected below: copy it with Ctrl+C (Cmd+C).',
        text,
      });
    }
  },
};

export const actions = [
  {
    id: 'snap',
    label: 'Snap to grid',
    glyph: 'S',
    title: 'Snap to grid: move every node onto the snap grid (the visible dots plus invisible midpoints), keeping shapes symmetric',
    run: ({ graph, view, history }) => history.run(() => snapNodesToGrid(graph, view)),
  },
  {
    id: 'renumber',
    label: 'Renumber nodes',
    glyph: 'R',
    title: 'Renumber nodes by height: 1 at the top, going down (level nodes left to right). Labels you typed by hand are kept.',
    run: ({ graph, history }) => history.run(() => renumberNodes(graph)),
  },
  {
    id: 'clearlabels',
    label: 'Clear labels',
    glyph: 'X',
    title: 'Clear labels: blank the labels of the selected nodes and lines (select them first)',
    run: ({ graph, ui, history }) => {
      const nodeIds = [...ui.group];
      const edgeIds = [...ui.edges];
      if (nodeIds.length === 0 && edgeIds.length === 0) {
        return showToast('Select nodes or lines first (lasso, or right-click), then Clear labels blanks their labels');
      }
      // One undo step for the lot. If every selected label is already blank,
      // nothing changes and no undo step is recorded.
      history.run(() =>
        graph.batch(() => {
          for (const id of nodeIds) graph.updateNode(id, { label: '' });
          for (const id of edgeIds) graph.updateEdge(id, { label: '' });
        })
      );
    },
  },
  {
    id: 'beautify',
    label: 'Beautify',
    glyph: 'B',
    title:
      'Beautify: rearrange the drawing by its structure — trees into levels, cycles and dense graphs onto a circle, bipartite graphs into two columns, anything else by a spring layout (Ctrl+Z restores)',
    run: ({ graph, view, canvas, history, requestRedraw }) => {
      const updates = beautifyPositions(graph);
      if (!updates) return showToast('Nothing to beautify yet: the canvas is empty');
      history.run(() => graph.moveNodes(updates));
      // Bring the rearranged drawing fully into view.
      const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const n of graph.nodes) {
        b.minX = Math.min(b.minX, n.x - n.radius);
        b.maxX = Math.max(b.maxX, n.x + n.radius);
        b.minY = Math.min(b.minY, n.y - n.radius);
        b.maxY = Math.max(b.maxY, n.y + n.radius);
      }
      view.reveal(b, canvas.clientWidth, canvas.clientHeight, 40);
      requestRedraw();
    },
  },
  {
    id: 'trash',
    label: 'Clear canvas',
    glyph: 'D',
    title: 'Clear the canvas: delete every node, edge, highlight and fill (Ctrl+Z brings them back)',
    end: true,
    run: ({ graph, history }) =>
      history.run(() =>
        graph.batch(() => {
          graph.remove({ nodeIds: graph.nodes.map((n) => n.id) });
          graph.clearMarks();
          graph.clearFills();
        })
      ),
  },
];

export const graphActions = [
  {
    id: 'complete',
    label: 'Complete graph…',
    title: 'Add a complete graph on n vertices (every pair joined)',
    key: 'k',
    run: (ctx) =>
      generate(ctx, {
        title: 'Complete graph',
        fields: [{ label: 'n (vertices)', min: 1, max: MAX_GENERATED, value: 5 }],
        build: ([n], preferred) => addCompleteGraph(ctx.graph, n, preferred),
      }),
  },
  {
    id: 'bipartite',
    label: 'Bipartite graph…',
    title: 'Add a complete bipartite graph with m vertices on one side and n on the other',
    key: 'b',
    run: (ctx) =>
      generate(ctx, {
        title: 'Complete bipartite graph',
        fields: [
          { label: 'm (left side)', min: 1, max: MAX_GENERATED, value: 3 },
          { label: 'n (right side)', min: 1, max: MAX_GENERATED, value: 3 },
        ],
        build: ([m, n], preferred) => addCompleteBipartite(ctx.graph, m, n, preferred),
      }),
  },
  {
    id: 'cycle',
    label: 'Cycle…',
    title: 'Add a cycle on n vertices (each joined to the next, the last back to the first)',
    key: 'c',
    run: (ctx) =>
      generate(ctx, {
        title: 'Cycle',
        fields: [{ label: 'n (vertices)', min: 1, max: MAX_GENERATED, value: 5 }],
        build: ([n], preferred) => addCycle(ctx.graph, n, preferred),
      }),
  },
];
