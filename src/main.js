// main.js — wires everything together. Contains no drawing or editing rules itself.

import { Graph } from './model.js';
import { History } from './history.js';
import { View } from './view.js';
import { UIState } from './ui-state.js';
import { Renderer } from './render.js';
import { PropertiesPanel } from './panel.js';
import { createLabelPopup } from './labelpopup.js';
import { attachInput } from './input.js';
import { isDialogOpen } from './dialog.js';
import { createDropdown } from './dropdown.js';
import { theme } from './theme.js';
import { tools, nodeTool, lineTool } from './tools/index.js';
import { actions, exportAction, graphActions, deleteSelection, selectAll } from './actions.js';
import { createImporter } from './importer.js';
import { createDock } from './dock.js';

const canvas = document.getElementById('canvas');
const toolbar = document.getElementById('toolbar');

// The data. New nodes/edges start with the theme's default styles.
const graph = new Graph({
  node: { radius: theme.node.radius, fill: theme.node.fill, stroke: theme.node.stroke },
  edge: {
    color: theme.edge.color,
    lineType: theme.edge.defaultLineType,
    width: theme.edge.defaultWidth,
    directed: theme.edge.defaultDirected,
  },
  layout: theme.edge.layout, // where parallel / curved edges and loops go
});
const history = new History(graph); // undo / redo
const view = new View(); // pan / zoom
const ui = new UIState(); // selection: a set of nodes and a set of edges (either may be empty)

let activeTool = nodeTool;

// The floating box for naming a line (opened by the Line and Lasso tools). The line it
// is open on is highlighted (see `labelEdge` below), so the box needs no pointer to it.
const labelPopup = createLabelPopup({
  stage: document.getElementById('stage'),
  graph,
  view,
  history,
  avoid: document.getElementById('node-panel'),
  requestRedraw: () => renderer.requestRedraw(),
});

// Transient things the renderer draws on top of the graph.
const overlay = () => ({ group: ui.group, selectedEdges: ui.edges, labelEdge: labelPopup.edgeId(), ...(activeTool.overlay() ?? {}) });
const renderer = new Renderer(canvas, graph, view, overlay);
renderer.onDraw = () => labelPopup.reposition(); // stays in place while panning/zooming
const ctx = { graph, view, ui, history, canvas, labelPopup, requestRedraw: () => renderer.requestRedraw() };

const input = attachInput(canvas, ctx, () => activeTool);
const panel = new PropertiesPanel(document.getElementById('node-panel'), graph, history, ui);

// ---- keep the side panel in step with the selection and the model -----------
function syncSelection() {
  // Drop selected things that no longer exist (deleted, or removed by undo).
  // Changing the selection fires this function again, so just return afterwards.
  const aliveNodes = [...ui.group].filter((id) => graph.getNode(id));
  const aliveEdges = [...ui.edges].filter((id) => graph.getEdge(id));
  if (aliveNodes.length !== ui.group.size || aliveEdges.length !== ui.edges.size) {
    return ui.setSelection(aliveNodes, aliveEdges);
  }

  if (aliveNodes.length === 0 && aliveEdges.length === 0) panel.hide();
  else {
    panel.show(
      aliveNodes.map((id) => graph.getNode(id)),
      aliveEdges.map((id) => graph.getEdge(id))
    );
  }
  renderer.requestRedraw();
}
ui.subscribe(syncSelection);
graph.subscribe(syncSelection);

// ---- toolbar -----------------------------------------------------------------
// Left to right:   Copy Import | Undo Redo | Lasso Node Line Trim | Graphs | Snap Renumber ClearLabels Beautify ...... Trash
// (Laser, Highlighter, Eraser and Paint bucket are in the floating cell: dock.js.)
// The small square buttons come from `actions` (see actions.js); the one marked
// `end` (Trash) is pushed to the right edge of the bar.
const addSeparator = () => {
  const sep = document.createElement('div');
  sep.className = 'sep';
  toolbar.appendChild(sep);
};
const runAction = (action) => Promise.resolve(action.run(ctx)).catch(console.error);

// Small square buttons. For now each shows a letter (`glyph`); real icons can replace
// it later. `aria-label` gives screen readers (and tests) the real name; `title` is
// the hover tooltip. A disabled one is a placeholder for something not built yet.
function addIconButton(action) {
  const b = document.createElement('button');
  b.className = 'icon-btn' + (action.end ? ' end' : '');
  b.dataset.action = action.id;
  b.textContent = action.glyph;
  b.title = action.title;
  b.setAttribute('aria-label', action.label);
  if (action.disabled) b.disabled = true;
  else b.addEventListener('click', () => runAction(action));
  toolbar.appendChild(b);
}

// Copy as TikZ and Import screenshot, at the far left. (Pasting or dropping a picture
// works too: see importer.js.)
const importer = createImporter(ctx);
addIconButton(exportAction);
addIconButton(importer.action);

// Undo / Redo: greyed out when there is nothing to undo / redo.
const undoButton = document.createElement('button');
undoButton.textContent = 'Undo';
undoButton.title = 'Undo (Ctrl+Z)';
undoButton.addEventListener('click', () => history.undo());
const redoButton = document.createElement('button');
redoButton.textContent = 'Redo';
redoButton.title = 'Redo (Ctrl+Shift+Z or Ctrl+Y)';
redoButton.addEventListener('click', () => history.redo());
toolbar.append(undoButton, redoButton);
function syncHistoryButtons() {
  undoButton.disabled = !history.canUndo;
  redoButton.disabled = !history.canRedo;
}
history.subscribe(syncHistoryButtons);
syncHistoryButtons();

// Tools (pick one). The Line tool is ONE button that is both the tool and its style
// menu (like the Graphs button): clicking it selects the tool and opens the menu.
// The toggles are independent, so Dotted + Directed gives a dotted arrow; Loop makes
// a plain click on a node add a loop to it.
addSeparator();
const lineMenu = createDropdown({
  label: `${lineTool.label} (${lineTool.key.toUpperCase()})`,
  title: 'Line tool: draw between nodes. The menu sets how new lines look.',
  onTrigger: () => setTool(lineTool),
  items: [
    { label: 'Dotted', toggle: { get: () => ui.lineStyle.dotted, set: (v) => ui.setLineStyle({ dotted: v }) } },
    { label: 'Directed', toggle: { get: () => ui.lineStyle.directed, set: (v) => ui.setLineStyle({ directed: v }) } },
    { label: 'Loop', hint: 'click a vertex', toggle: { get: () => ui.lineStyle.loop, set: (v) => ui.setLineStyle({ loop: v }) } },
  ],
});

const buttons = new Map(); // tool id -> its toolbar button, so the active one can be highlighted
for (const tool of tools) {
  if (tool.dock) continue; // Laser, Highlighter, Eraser, Paint bucket live in the floating cell
  if (tool.id === 'line') {
    toolbar.appendChild(lineMenu.element);
    buttons.set(tool.id, lineMenu.trigger);
    continue;
  }
  const b = document.createElement('button');
  b.textContent = `${tool.label} (${tool.key.toUpperCase()})`;
  b.addEventListener('click', () => setTool(tool));
  toolbar.appendChild(b);
  buttons.set(tool.id, b);
}

// The premade graphs live in ONE dropdown; each also has a keybind (shown in the menu).
addSeparator();
const graphsMenu = createDropdown({
  label: 'Graphs',
  title: 'Add a premade graph',
  items: graphActions.map((a) => ({ label: a.label, hint: a.key.toUpperCase(), run: () => runAction(a) })),
});
toolbar.appendChild(graphsMenu.element);

// The rest of the small square buttons: Snap, Renumber, Clear labels, Beautify,
// then Trash at the right edge.
addSeparator();
for (const action of actions) addIconButton(action);

// The floating cell at the canvas's left edge: the annotation tools and their settings.
const dock = createDock({ stage: document.getElementById('stage'), tools, ui, onPick: (tool) => setTool(tool) });
for (const [id, b] of dock.buttons) buttons.set(id, b); // so they highlight like any tool button

function setTool(tool) {
  activeTool.cancel(ctx); // drop any half-finished gesture of the old tool (the selection is kept)
  input.reset();
  activeTool = tool;
  canvas.style.cursor = tool.cursor;
  for (const [id, b] of buttons) b.classList.toggle('active', id === tool.id);
  dock.setActive(tool.id); // the flyout follows the tool (and hides for tools without settings)
  renderer.requestRedraw();
}

// ---- keyboard --------------------------------------------------------------
window.addEventListener('keydown', (e) => {
  if (isDialogOpen()) return; // a popup is open: leave the keyboard to it

  // Undo / redo (Cmd on a Mac). Handled even while typing in a panel field, so
  // the shortcut always means "undo the graph" rather than the browser's own
  // text-box undo, which would fight with our live edits.
  // Is the keyboard in a form field that takes typing (the panel's label box, for
  // instance)? Then plain keys belong to the field. (A checkbox you just clicked
  // keeps keyboard focus but takes no typing, so it must not swallow shortcuts.)
  const t = e.target;
  // (Sliders and color pickers keep focus after use but take no typing either.)
  const typesText =
    (t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'color'].includes(t.type)) ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement;

  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase();
    const wantsUndo = key === 'z' && !e.shiftKey;
    const wantsRedo = (key === 'z' && e.shiftKey) || key === 'y';
    if (wantsUndo || wantsRedo) {
      e.preventDefault();
      // Leave any field being edited first, so the panel shows the restored values.
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
      if (wantsUndo) history.undo();
      else history.redo();
    } else if (key === 'a' && !e.shiftKey && !typesText) {
      // Select all nodes. In a text field, Cmd/Ctrl+A keeps its usual meaning there
      // (select the text), and is left alone.
      e.preventDefault();
      selectAll(ctx);
    }
    return;
  }
  if (e.altKey) return;
  if (typesText) return;
  if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault(); // Backspace must not also act as the browser's "go back"
    deleteSelection(ctx);
    return;
  }
  if (e.key === 'Escape') {
    activeTool.cancel(ctx); // abandon a gesture in progress...
    ui.clear(); // ...and clear the selection (which closes the properties window)
    return;
  }
  const key = e.key.toLowerCase();
  const tool = tools.find((x) => x.key === key);
  if (tool) return setTool(tool);
  const graphAction = graphActions.find((x) => x.key === key);
  if (graphAction) {
    // The dialog this opens focuses its first field *during* this keydown. Without
    // preventDefault the browser would then type the shortcut letter into that
    // field, wiping its default value.
    e.preventDefault();
    runAction(graphAction);
  }
});

setTool(activeTool);

// Debug handle for poking at things from the browser console (and for tests).
window.__app = {
  graph,
  history,
  view,
  ui,
  tools,
  setTool,
  getTool: () => activeTool,
  labelPopup,
  importer,
  renderer,
  dock,
  requestRedraw: ctx.requestRedraw,
};
