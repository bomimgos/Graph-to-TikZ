// panel.js — the properties window. The selection can hold nodes AND edges, and
// the window shows a section for whichever kinds are present:
//   * nodes   — label, size, colors (one-click palette), fill, border. With several
//               nodes the label is grayed out (one label can't name many nodes);
//               everything else applies to ALL of them.
//   * edges   — label, colors (palette), color, line type, width (thin/normal/thick),
//               whether directed. With several edges the label is grayed out, the
//               rest applies to all; the bend-handle controls (snap + reset) only
//               appear for a single non-loop edge.
// Edits are applied live (as you type or drag a color) by calling the model's
// updateNode / updateEdge, which sanitize the values and notify the renderer.

import { MAX_LABEL_LENGTH, RADIUS_MIN, RADIUS_MAX, LINE_TYPES, LINE_WIDTHS } from './model.js';
import { theme } from './theme.js';

function el(tag, text, className) {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (className) e.className = className;
  return e;
}

function makeInput(type, props = {}) {
  const input = document.createElement('input');
  input.type = type;
  Object.assign(input, props);
  return input;
}

function row(labelText, control, tooltip) {
  const r = el('label', null, 'row');
  if (tooltip) r.title = tooltip;
  r.appendChild(el('span', labelText));
  r.appendChild(control);
  return r;
}

/** A row of one-click color squares (the theme's palette). */
function makeSwatches(onPick) {
  const wrap = el('div', null, 'swatches');
  for (const { name, hex } of theme.palette) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.title = name;
    b.dataset.color = hex;
    b.style.background = hex;
    b.addEventListener('click', () => onPick(hex));
    wrap.appendChild(b);
  }
  return wrap;
}

/** "3 nodes", "1 edge" — for the window's title. */
function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

export class PropertiesPanel {
  /**
   * @param {HTMLElement} root
   * @param {import('./model.js').Graph} graph
   * @param {import('./history.js').History} history
   * @param {import('./ui-state.js').UIState} ui
   */
  constructor(root, graph, history, ui) {
    this.root = root;
    this.graph = graph;
    this.history = history;
    this.ui = ui;
    // What the panel is currently showing: { nodeIds: [sorted], edgeIds: [sorted] }.
    this.target = null;

    this.title = el('h2');

    // ---- node controls ----
    this.label = makeInput('text', { maxLength: MAX_LABEL_LENGTH, autocomplete: 'off', spellcheck: false });
    this.radius = makeInput('number', { min: RADIUS_MIN, max: RADIUS_MAX, step: 1 });
    this.nodeSwatches = makeSwatches((hex) => this._editNodes({ fill: hex }));
    this.fill = makeInput('color');
    this.stroke = makeInput('color');
    this.nodeSection = el('div', null, 'section');
    this.nodeSection.append(
      row('Label', this.label),
      row('Size', this.radius, 'Circle size (its radius). The label text scales with it.'),
      row('Colors', this.nodeSwatches, 'One click fills the circle with this color (the label flips to white on dark fills)'),
      row('Fill', this.fill),
      row('Border', this.stroke)
    );

    // ---- edge controls ----
    this.edgeLabel = makeInput('text', { maxLength: MAX_LABEL_LENGTH, autocomplete: 'off', spellcheck: false });
    this.edgeSwatches = makeSwatches((hex) => this._editEdges({ color: hex }));
    this.edgeColor = makeInput('color');
    this.lineType = document.createElement('select');
    for (const type of LINE_TYPES) {
      const opt = el('option', type[0].toUpperCase() + type.slice(1));
      opt.value = type;
      this.lineType.appendChild(opt);
    }
    // Width: three preset buttons; the one in use is highlighted.
    this.widthButtons = new Map();
    const widths = el('div', null, 'segmented');
    for (const w of LINE_WIDTHS) {
      const b = el('button', w[0].toUpperCase() + w.slice(1));
      b.type = 'button';
      b.dataset.width = w;
      b.addEventListener('click', () => this._editEdges({ width: w }));
      this.widthButtons.set(w, b);
      widths.appendChild(b);
    }
    this.directed = makeInput('checkbox');
    // Shaping the line by hand. Loops are placed automatically, and with several
    // lines selected there are no handles, so these hide.
    this.threePoint = makeInput('checkbox');
    this.snapCurve = makeInput('checkbox');
    this.resetCurve = el('button', 'Reset curve');
    this.resetCurve.type = 'button';
    this.resetCurve.title = 'Forget the hand-made shape; the line goes back to its automatic place';
    this.curveSection = el('div', null, 'curve-controls');
    this.curveSection.append(
      row(
        '3 points',
        this.threePoint,
        'Shape the line through three draggable points instead of one. Turning this off hides the handles; the shape stays until Reset curve.'
      ),
      row('Snap curve', this.snapCurve, 'Dragging a round handle locks it to the grid (including the invisible points between dots)'),
      this.resetCurve
    );
    this.edgeSection = el('div', null, 'section');
    this.edgeSection.append(
      row('Label', this.edgeLabel, 'Text drawn along the line (also opened by clicking the line)'),
      row('Colors', this.edgeSwatches, 'One click paints the line this color'),
      row('Color', this.edgeColor),
      row('Line', this.lineType),
      row('Width', widths, 'How thick the line is drawn (and exported)'),
      row('Directed', this.directed, 'Arrowhead in the middle of the line, pointing toward the end it was drawn to'),
      this.curveSection
    );

    root.replaceChildren(this.title, this.nodeSection, this.edgeSection);

    this._wire();
    this.hide();
  }

  // Every edit is an undo step, but edits to the SAME field of the same item(s)
  // within a second fold into one (typing "abc" or dragging a color picker
  // should undo in one go, not letter by letter). Editing several things is
  // one step too: the batch makes it a single change.
  _editNodes(patch) {
    const ids = this.target?.nodeIds;
    if (!ids?.length) return;
    this.history.run(
      () =>
        this.graph.batch(() => {
          for (const id of ids) this.graph.updateNode(id, patch);
        }),
      { coalesceKey: `nodes:${ids.join(',')}:${Object.keys(patch)[0]}` }
    );
  }

  _editEdges(patch) {
    const ids = this.target?.edgeIds;
    if (!ids?.length) return;
    this.history.run(
      () =>
        this.graph.batch(() => {
          for (const id of ids) this.graph.updateEdge(id, patch);
        }),
      { coalesceKey: `edges:${ids.join(',')}:${Object.keys(patch)[0]}` }
    );
  }

  _wire() {
    this.label.addEventListener('input', () => this._editNodes({ label: this.label.value }));
    this.fill.addEventListener('input', () => this._editNodes({ fill: this.fill.value }));
    this.stroke.addEventListener('input', () => this._editNodes({ stroke: this.stroke.value }));
    this.edgeLabel.addEventListener('input', () => this._editEdges({ label: this.edgeLabel.value }));
    this.edgeColor.addEventListener('input', () => this._editEdges({ color: this.edgeColor.value }));
    this.lineType.addEventListener('input', () => this._editEdges({ lineType: this.lineType.value }));
    this.directed.addEventListener('change', () => this._editEdges({ directed: this.directed.checked }));
    this.snapCurve.addEventListener('change', () => this.ui.setSnapCurve(this.snapCurve.checked));
    this.threePoint.addEventListener('change', () => {
      const id = this.target?.edgeIds[0];
      if (id == null) return;
      this.history.run(() => this.graph.setThreePoint(id, this.threePoint.checked));
    });
    this.resetCurve.addEventListener('click', () => this._editEdges({ curve: null }));

    // Size: while typing, only apply values already in range (typing "24" passes
    // through "2", which is too small and shouldn't flicker the node to the
    // minimum). When the field is committed (Enter / click away), clamp and show
    // the real value.
    this.radius.addEventListener('input', () => {
      const v = this.radius.valueAsNumber;
      if (v >= RADIUS_MIN && v <= RADIUS_MAX) this._editNodes({ radius: v });
    });
    this.radius.addEventListener('change', () => {
      const v = this.radius.valueAsNumber;
      if (!Number.isNaN(v)) this._editNodes({ radius: v });
      this._refresh();
    });
  }

  /** Show the panel for a selection: arrays of node objects and edge objects (either may be empty). */
  show(nodes, edges) {
    const nodeIds = nodes.map((n) => n.id).sort((a, b) => a - b);
    const edgeIds = edges.map((e) => e.id).sort((a, b) => a - b);
    const t = this.target;
    const sameList = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
    const switched = !t || !sameList(t.nodeIds, nodeIds) || !sameList(t.edgeIds, edgeIds);
    this.target = { nodeIds, edgeIds };

    const parts = [];
    if (nodes.length) parts.push(nodes.length === 1 ? 'Node' : plural(nodes.length, 'node'));
    if (edges.length) parts.push(edges.length === 1 ? 'Edge' : plural(edges.length, 'edge'));
    this.title.textContent = parts.join(', ');

    this.nodeSection.hidden = nodes.length === 0;
    this.edgeSection.hidden = edges.length === 0;
    if (nodes.length) this._fillNodes(nodes, switched);
    if (edges.length) this._fillEdges(edges, switched);
    this.root.hidden = false;
  }

  /** Show the panel for one or more nodes (kept for callers/tests that only have nodes). */
  showNodes(nodes) {
    this.show(nodes, []);
  }

  /** Show the panel for one edge. */
  showEdge(edge) {
    this.show([], [edge]);
  }

  hide() {
    this.target = null;
    this.root.hidden = true;
  }

  // Put values into the controls. A control you are in the middle of typing into
  // is left alone (otherwise the panel would overwrite your typing every time the
  // model changes), unless `force` is set — which we do when the panel switches
  // to different item(s).
  _setter(force) {
    return (control, value) => {
      if (force || document.activeElement !== control) control.value = value;
    };
  }

  _fillNodes(nodes, force) {
    const set = this._setter(force);
    const many = nodes.length > 1;

    // One label can't name many nodes, so with several selected it is grayed out.
    this.label.disabled = many;
    this.label.placeholder = many ? 'multiple' : '';
    set(this.label, many ? '' : nodes[0].label);

    // For a property the nodes disagree about, show a blank (size) or the first
    // node's value (colors can't be blank). Whatever you set applies to all.
    const common = (key) => (nodes.every((n) => n[key] === nodes[0][key]) ? nodes[0][key] : null);
    this.radius.placeholder = many ? 'mixed' : '';
    set(this.radius, common('radius') ?? '');
    set(this.fill, common('fill') ?? nodes[0].fill);
    set(this.stroke, common('stroke') ?? nodes[0].stroke);
    this._markSwatches(this.nodeSwatches, common('fill'));
  }

  _fillEdges(edges, force) {
    const set = this._setter(force);
    const many = edges.length > 1;
    const common = (key) => (edges.every((e) => e[key] === edges[0][key]) ? edges[0][key] : null);

    this.edgeLabel.disabled = many;
    this.edgeLabel.placeholder = many ? 'multiple' : '';
    set(this.edgeLabel, many ? '' : edges[0].label);

    set(this.edgeColor, common('color') ?? edges[0].color);
    this._markSwatches(this.edgeSwatches, common('color'));
    set(this.lineType, common('lineType') ?? edges[0].lineType);
    const width = common('width');
    for (const [w, b] of this.widthButtons) b.classList.toggle('active', w === width);
    // Directed: checked / unchecked when they agree, the "dash" look when mixed.
    const dir = common('directed');
    if (force || document.activeElement !== this.directed) {
      this.directed.checked = dir === true;
      this.directed.indeterminate = dir === null;
    }

    // Bend handles exist only when ONE line is selected, and loops have none.
    this.curveSection.hidden = many || edges[0].from === edges[0].to;
    this.threePoint.checked = !!(edges[0].curve?.points && edges[0].curve.shown);
    this.snapCurve.checked = this.ui.snapCurve;
    this.resetCurve.disabled = many || !edges[0].curve;
  }

  /** Outline the swatch that matches the current color (if any). */
  _markSwatches(wrap, hex) {
    for (const b of wrap.children) b.classList.toggle('active', b.dataset.color === hex);
  }

  // Re-read the shown values from the model, overwriting even a focused control
  // (used after a committed Size edit, so the clamped value appears).
  _refresh() {
    const t = this.target;
    if (!t) return;
    const nodes = t.nodeIds.map((id) => this.graph.getNode(id)).filter(Boolean);
    const edges = t.edgeIds.map((id) => this.graph.getEdge(id)).filter(Boolean);
    if (nodes.length) this._fillNodes(nodes, true);
    if (edges.length) this._fillEdges(edges, true);
  }
}
