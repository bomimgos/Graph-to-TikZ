// dock.js — the floating cell at the canvas's left edge: a slim column holding the
// annotation tools (Laser pointer, Highlighter, Eraser, Paint bucket). When the
// active tool has settings, a flyout beside the cell shows them:
//   Highlighter  — color (swatches + any color), thickness, opacity
//   Eraser       — mode (Stroke / Standard), size
//   Paint bucket — color (swatches + any color), opacity
// Settings live in ui-state (ui.pen / ui.eraser / ui.bucket): kept while the page
// is open, never part of the drawing or of undo.

import { theme } from './theme.js';

// Small line icons (24×24, drawn in the button's text color). The Highlighter and
// Paint bucket icons carry a bar in the tool's current color.
const ICONS = {
  laser:
    '<circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="7.5" opacity="0.45"/>' +
    '<path d="M12 1.5v2.5M12 20v2.5M1.5 12H4M20 12h2.5" opacity="0.45"/>',
  pen: '<path d="M14.5 3.5l5 5-8.5 8.5H6v-5z"/><path d="M11.5 6.5l5 5"/><rect class="swatch-bar" x="3" y="19.5" width="18" height="3" rx="1" stroke="none"/>',
  eraser:
    '<path d="M8.5 18.5l-4-4a1.6 1.6 0 0 1 0-2.3l7.7-7.7a1.6 1.6 0 0 1 2.3 0l5 5a1.6 1.6 0 0 1 0 2.3l-6.7 6.7z"/>' +
    '<path d="M9 9.7l6.3 6.3"/><path d="M8.5 18.5H20"/>',
  bucket:
    '<path d="M4 10.5l7-7 7.5 7.5-7 7a1.6 1.6 0 0 1-2.3 0L4 12.8a1.6 1.6 0 0 1 0-2.3z"/><path d="M4.5 11h14"/>' +
    '<path d="M20.5 13.5s1.7 2.2 1.7 3.4a1.7 1.7 0 0 1-3.4 0c0-1.2 1.7-3.4 1.7-3.4z" fill="currentColor"/>' +
    '<rect class="swatch-bar" x="3" y="19.5" width="13" height="3" rx="1" stroke="none"/>',
};

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

/** A labelled row of the flyout (`stacked`: the label above a full-width control). */
function row(label, control, stacked = false) {
  const r = el('div', stacked ? 'dock-row stacked' : 'dock-row');
  const l = el('span', 'dock-label', label);
  r.append(l, control);
  return r;
}

/**
 * Color choice: a strip of swatches plus "any color" (a native color picker).
 * `get` reads the current color, `set` stores a new one.
 */
function colorPicker(swatches, get, set) {
  const wrap = el('div', 'dock-swatches');
  const buttons = swatches.map((hex) => {
    const b = el('button', 'swatch');
    b.type = 'button';
    b.title = hex;
    b.dataset.color = hex;
    b.style.background = hex;
    b.addEventListener('click', () => set(hex));
    wrap.appendChild(b);
    return b;
  });
  const custom = document.createElement('input');
  custom.type = 'color';
  custom.className = 'dock-custom-color';
  custom.title = 'Any color';
  custom.setAttribute('aria-label', 'Any color');
  custom.addEventListener('input', () => set(custom.value));
  wrap.appendChild(custom);
  const sync = () => {
    const c = get();
    for (const b of buttons) b.classList.toggle('active', b.dataset.color === c);
    if (document.activeElement !== custom) custom.value = c;
  };
  return { element: wrap, sync };
}

/** A slider with its value shown beside it. `format` turns the value into text. */
function slider(name, min, max, step, get, set, format) {
  const wrap = el('div', 'dock-slider');
  const input = document.createElement('input');
  input.type = 'range';
  input.min = min;
  input.max = max;
  input.step = step;
  input.setAttribute('aria-label', name);
  const out = el('span', 'dock-value');
  input.addEventListener('input', () => set(input.valueAsNumber));
  wrap.append(input, out);
  const sync = () => {
    const v = get();
    if (document.activeElement !== input) input.value = v;
    out.textContent = format(v);
  };
  return { element: wrap, sync };
}

/** Joined buttons, one per choice; the current one is highlighted. */
function segmented(name, choices, get, set) {
  const wrap = el('div', 'dock-segmented');
  wrap.setAttribute('role', 'group');
  wrap.setAttribute('aria-label', name);
  const buttons = choices.map(({ value, label }) => {
    const b = el('button', null, label);
    b.type = 'button';
    b.dataset.value = value;
    b.addEventListener('click', () => set(value));
    wrap.appendChild(b);
    return b;
  });
  const sync = () => {
    for (const b of buttons) b.classList.toggle('active', b.dataset.value === get());
  };
  return { element: wrap, sync };
}

/**
 * Build the cell inside `stage`.
 * @param {{ stage: HTMLElement, tools: object[], ui: import('./ui-state.js').UIState, onPick: (tool) => void }} opts
 * @returns {{ element: HTMLElement, buttons: Map<string, HTMLButtonElement>, setActive: (toolId: string) => void }}
 */
export function createDock({ stage, tools, ui, onPick }) {
  const root = el('div');
  root.id = 'dock';
  const cell = el('div', 'dock-cell');
  cell.setAttribute('role', 'toolbar');
  cell.setAttribute('aria-label', 'Annotation tools');
  const flyout = el('div', 'dock-flyout');
  flyout.hidden = true;
  root.append(cell, flyout);
  stage.appendChild(root);

  const buttons = new Map();
  for (const tool of tools.filter((t) => t.dock)) {
    const b = el('button', 'dock-btn');
    b.type = 'button';
    b.dataset.tool = tool.id;
    b.title = tool.title;
    b.setAttribute('aria-label', tool.label);
    b.innerHTML =
      `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" ` +
      `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[tool.id] ?? ''}</svg>`;
    // Clicking the tool that is already active shows or hides its settings
    // (the tool stays active); clicking any other tool picks it, settings open.
    b.addEventListener('click', () => {
      if (tool.id === activeId && panels[tool.id]) {
        flyout.hidden = !flyout.hidden;
        b.setAttribute('aria-expanded', String(!flyout.hidden));
      } else onPick(tool);
    });
    cell.appendChild(b);
    buttons.set(tool.id, b);
  }

  // ---- the settings panels, one per tool that has settings ----
  const setPen = (patch) => ui.setToolSettings('pen', patch);
  const setEraser = (patch) => ui.setToolSettings('eraser', patch);
  const setBucket = (patch) => ui.setToolSettings('bucket', patch);
  const pct = (v) => `${Math.round(v * 100)}%`;

  const penColor = colorPicker(theme.marker.swatches, () => ui.pen.color, (c) => setPen({ color: c }));
  const [wMin, wMax] = theme.marker.widthRange;
  const penWidth = slider('Thickness', wMin, wMax, 1, () => ui.pen.width, (v) => setPen({ width: v }), (v) => `${v}`);
  const penOpacity = slider('Opacity', 0.1, 1, 0.05, () => ui.pen.opacity, (v) => setPen({ opacity: v }), pct);
  // A sample stroke, so the three settings can be judged together.
  const penSample = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  penSample.setAttribute('class', 'dock-sample');
  penSample.setAttribute('viewBox', '0 0 176 40');
  penSample.innerHTML = '<path d="M14 28 C 50 4, 90 40, 162 14" fill="none" stroke-linecap="round"/>';
  const penPanel = el('div', 'dock-panel');
  penPanel.append(
    el('div', 'dock-title', 'Highlighter'),
    penSample,
    row('Color', penColor.element, true),
    row('Thickness', penWidth.element),
    row('Opacity', penOpacity.element)
  );

  const eraserMode = segmented(
    'Eraser mode',
    [
      { value: 'stroke', label: 'Stroke' },
      { value: 'standard', label: 'Standard' },
    ],
    () => ui.eraser.mode,
    (v) => setEraser({ mode: v })
  );
  const [sMin, sMax] = theme.eraser.sizeRange;
  const eraserSize = slider('Size', sMin, sMax, 1, () => ui.eraser.size, (v) => setEraser({ size: v }), (v) => `${v}`);
  const eraserHint = el('div', 'dock-hint');
  const eraserPanel = el('div', 'dock-panel');
  eraserPanel.append(el('div', 'dock-title', 'Eraser'), row('Mode', eraserMode.element), row('Size', eraserSize.element), eraserHint);

  const bucketColor = colorPicker(
    theme.palette.map((p) => p.hex),
    () => ui.bucket.color,
    (c) => setBucket({ color: c })
  );
  const bucketOpacity = slider('Opacity', 0.1, 1, 0.05, () => ui.bucket.opacity, (v) => setBucket({ opacity: v }), pct);
  const bucketPanel = el('div', 'dock-panel');
  bucketPanel.append(
    el('div', 'dock-title', 'Paint bucket'),
    row('Color', bucketColor.element, true),
    row('Opacity', bucketOpacity.element),
    el('div', 'dock-hint', 'Click inside a region enclosed by lines. Clicking a filled region recolors it.')
  );

  const panels = { pen: penPanel, eraser: eraserPanel, bucket: bucketPanel };
  let activeId = null;

  function sync() {
    penColor.sync();
    penWidth.sync();
    penOpacity.sync();
    const stroke = penSample.querySelector('path');
    stroke.setAttribute('stroke', ui.pen.color);
    stroke.setAttribute('stroke-width', Math.min(ui.pen.width, 30));
    stroke.setAttribute('stroke-opacity', ui.pen.opacity);
    eraserMode.sync();
    eraserSize.sync();
    eraserHint.textContent =
      ui.eraser.mode === 'stroke'
        ? 'Deletes every whole highlighter stroke it touches.'
        : 'Rubs away just the ink under it.';
    bucketColor.sync();
    bucketOpacity.sync();
    // The icons' color bars show the current colors.
    buttons.get('pen')?.querySelector('.swatch-bar')?.setAttribute('fill', ui.pen.color);
    buttons.get('bucket')?.querySelector('.swatch-bar')?.setAttribute('fill', ui.bucket.color);
  }
  ui.subscribe(sync);
  sync();

  /** Show the flyout for the active tool (if it has settings), next to its button. */
  function setActive(toolId) {
    activeId = toolId;
    const panel = panels[toolId];
    flyout.hidden = !panel;
    for (const [id, b] of buttons) {
      if (panels[id]) b.setAttribute('aria-expanded', String(id === toolId));
    }
    if (!panel) return;
    flyout.replaceChildren(panel);
    // Level with the tool's button, so it reads as "this button's settings".
    const b = buttons.get(toolId);
    flyout.style.top = `${b.offsetTop}px`;
  }

  return { element: root, buttons, setActive, activeId: () => activeId };
}
