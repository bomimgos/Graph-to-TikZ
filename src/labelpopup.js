// labelpopup.js — the small floating input for naming a line, in the spirit of
// AutoCAD's dynamic input or Fusion's dimension box.
//
// It opens (see the Line and Lasso tools) right after you draw a line, and when you
// click an existing one. The line it is open on is highlighted, so the box does not
// need to point at it. The box sits out past the TOP-RIGHT corner of the invisible
// box around the joined object the line belongs to (Graph.componentBounds), which
// keeps it well clear of the drawing. Where that spot would run off the canvas or land
// on the properties window it tries the next spot (see SPOTS), and as a last resort
// stays at the first one but is pulled back onto the canvas.
//
// Typing puts the label on the line immediately (a live preview). Then:
//   Enter           keeps it and closes
//   Escape          puts the label back the way it was and closes
//   click anywhere  keeps what is typed and closes (leaving the box empty is fine)
// Because the box has the keyboard while it is open, letters you type go into it,
// NOT to the tool shortcuts; Escape or a click gets the shortcuts back.
//
// Everything done while it is open is ONE undo step. For a freshly drawn line the Line
// tool starts that step itself (history.begin()) before creating the line, so the
// line and its label undo together; open() joins it.

import { MAX_LABEL_LENGTH } from './model.js';

const GAP = 12; // px between the object's invisible box and the popup
const MARGIN = 8; // px the box keeps clear of the canvas edge and of the properties window

// Where to try the popup, in order, around the object's box B (screen pixels) for a popup w x h:
// each gives its top-left corner.
const SPOTS = [
  (B, w, h) => [B.x1 + GAP, B.y0 - GAP - h], // out past the top-right corner (the preferred spot)
  (B, w, h) => [B.x1 - w, B.y0 - GAP - h], // above the box, flush with its right side
  (B, w, h) => [B.x1 + GAP, B.y0], // beside the box, level with its top
  (B, w, h) => [B.x0 - GAP - w, B.y0 - GAP - h], // out past the top-left corner
  (B, w, h) => [B.x0, B.y0 - GAP - h], // above the box, flush with its left side
  (B, w, h) => [B.x1 + GAP, B.y1 + GAP], // out past the bottom-right corner
];

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}

/**
 * @param {{ stage: HTMLElement, graph, view, history, avoid?: HTMLElement, requestRedraw: () => void }} opts
 *   stage: the element the canvas fills (the popup is positioned inside it)
 *   avoid: an element (the properties window) the box should not cover while it is visible
 *   requestRedraw: asks for a repaint (the highlight on the line comes and goes with the popup)
 */
export function createLabelPopup({ stage, graph, view, history, avoid, requestRedraw }) {
  const root = el('div', 'label-popup');
  const box = el('div', 'box');
  const input = el('input');
  input.type = 'text';
  input.maxLength = MAX_LABEL_LENGTH;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', 'Line label');
  box.append(el('span', 'caption', 'Label'), input);
  root.append(box);
  root.hidden = true;
  stage.appendChild(root);

  let current = null; // { id, original } while open

  /** Close. keep = true leaves the label as typed; false restores the original. */
  function finish(keep) {
    if (!current) return;
    const { id, original } = current;
    current = null; // first, so the blur that hiding causes does nothing
    if (graph.getEdge(id)) graph.updateEdge(id, { label: keep ? input.value.trim() : original });
    root.hidden = true;
    if (document.activeElement === input) input.blur();
    history.end();
    requestRedraw(); // the highlight on the line goes
  }

  /** Put the box in place: out past the top-right corner of the line's object, or the next spot that fits. */
  function reposition() {
    if (!current) return;
    const edge = graph.getEdge(current.id);
    const bounds = edge && graph.boundsOfComponentWith(edge.from);
    if (!bounds) return;
    const p0 = view.worldToScreen({ x: bounds.minX, y: bounds.minY });
    const p1 = view.worldToScreen({ x: bounds.maxX, y: bounds.maxY });
    const B = { x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y };
    const W = stage.clientWidth;
    const H = stage.clientHeight;
    const w = box.offsetWidth;
    const h = box.offsetHeight;

    // The properties window, in the stage's coordinates.
    let blocked = null;
    if (avoid && !avoid.hidden) {
      const s = stage.getBoundingClientRect();
      const r = avoid.getBoundingClientRect();
      blocked = { x0: r.left - s.left - MARGIN, y0: r.top - s.top - MARGIN, x1: r.right - s.left + MARGIN, y1: r.bottom - s.top + MARGIN };
    }
    const fits = ([x0, y0]) => {
      const onCanvas = x0 >= MARGIN && x0 + w <= W - MARGIN && y0 >= MARGIN && y0 + h <= H - MARGIN;
      const clear = !blocked || x0 + w < blocked.x0 || x0 > blocked.x1 || y0 + h < blocked.y0 || y0 > blocked.y1;
      return onCanvas && clear;
    };
    const spots = SPOTS.map((spot) => spot(B, w, h));
    let [x0, y0] = spots.find(fits) ?? spots[0];
    if (!spots.some(fits)) {
      // Nowhere is clear (a crowded corner of a small window): keep the preferred
      // spot but at least keep the box on the canvas.
      x0 = Math.max(MARGIN, Math.min(x0, W - w - MARGIN));
      y0 = Math.max(MARGIN, Math.min(y0, H - h - MARGIN));
    }
    box.style.left = `${x0}px`;
    box.style.top = `${y0}px`;
  }

  /** Open the popup on edge `id`. (Joins the undo step already started, if any.) */
  function open(id) {
    const edge = graph.getEdge(id);
    if (!edge) return;
    finish(true); // a box already open on another line closes first
    history.begin();
    current = { id, original: edge.label };
    input.value = edge.label;
    root.hidden = false;
    reposition();
    input.focus();
    input.select(); // so typing replaces an existing label
    requestRedraw(); // highlight the line
  }

  // Live preview: the label is on the line as you type.
  input.addEventListener('input', () => {
    if (current && graph.getEdge(current.id)) graph.updateEdge(current.id, { label: input.value });
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  });
  // Leaving the box any other way (Tab, the window losing focus) keeps what is typed.
  input.addEventListener('blur', () => finish(true));
  // A press anywhere outside the box closes it BEFORE whatever was pressed gets to
  // act, so the label and that action are separate undo steps.
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (current && !root.contains(e.target)) finish(true);
    },
    true
  );

  return {
    open,
    close: () => finish(true),
    isOpen: () => current !== null,
    /** The id of the edge the popup is open on (it is drawn highlighted), or null. */
    edgeId: () => current?.id ?? null,
    reposition,
  };
}
