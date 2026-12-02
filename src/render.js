// render.js — draws the model onto a <canvas>. Pure output: it never changes the model.
//
// Ideas that keep this smooth:
//  1. Redraw only when something changed (requestRedraw sets a flag, and one
//     requestAnimationFrame callback per frame does the work).
//  2. Account for devicePixelRatio, so lines stay crisp on high-DPI screens.
//  3. Pan and zoom are ONE canvas transform: we draw in world coordinates and
//     let the transform map them to the screen, so no per-object math.

import { theme, contrastText, arrowSize } from './theme.js';
import { gridSpacing } from './grid.js';
import { midArrowCorners } from './edgeshape.js';
import { resolveFills } from './faces.js';

/** Paint one piece of ink (a pen stroke, or an eraser rub-out) onto context c. */
function paintInk(c, m) {
  c.lineCap = 'round';
  c.lineJoin = 'round';
  if (m.kind === 'erase') {
    c.globalCompositeOperation = 'destination-out';
    c.globalAlpha = 1;
    c.strokeStyle = c.fillStyle = '#000000';
  } else {
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = m.opacity;
    c.strokeStyle = c.fillStyle = m.color;
  }
  c.lineWidth = m.width;
  traceStroke(c, m.points, m.width);
  c.globalCompositeOperation = 'source-over';
  c.globalAlpha = 1;
  c.lineCap = 'butt';
  c.lineJoin = 'miter';
}

/** Start a path around a face: its boundary, plus each hole as its own ring. */
function traceFace(ctx, face) {
  ctx.beginPath();
  for (const ring of [face.pts, ...face.holes]) {
    ctx.moveTo(ring[0].x, ring[0].y);
    for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i].x, ring[i].y);
    ctx.closePath();
  }
}

/**
 * Paint a freehand stroke through `pts` (already styled by the caller). A single
 * point is a round dot `width` across. Otherwise the path runs through the
 * MIDPOINTS between samples, using each sample as a curve's control point — this
 * smooths away the corners between mouse samples without leaving the hand's path.
 */
function traceStroke(ctx, pts, width) {
  ctx.beginPath();
  if (pts.length === 1) {
    ctx.arc(pts[0].x, pts[0].y, width / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2;
    const my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
}

/** How thick edge `e` is drawn, from its width preset (see theme.edge.widths). */
function edgeWidth(e) {
  return theme.edge.widths[e.width] ?? theme.edge.widths.normal;
}

/** Trace an edge's shape (line, curve or loop) as the current canvas path. */
function tracePath(ctx, s) {
  ctx.beginPath();
  if (s.kind === 'line') {
    ctx.moveTo(s.p0.x, s.p0.y);
    ctx.lineTo(s.p1.x, s.p1.y);
  } else if (s.kind === 'quad') {
    ctx.moveTo(s.p0.x, s.p0.y);
    ctx.quadraticCurveTo(s.c.x, s.c.y, s.p1.x, s.p1.y);
  } else if (s.kind === 'multi') {
    ctx.moveTo(s.segs[0].p0.x, s.segs[0].p0.y);
    for (const g of s.segs) ctx.bezierCurveTo(g.c1.x, g.c1.y, g.c2.x, g.c2.y, g.p1.x, g.p1.y);
  } else {
    ctx.moveTo(s.p0.x, s.p0.y);
    ctx.bezierCurveTo(s.c1.x, s.c1.y, s.c2.x, s.c2.y, s.p1.x, s.p1.y);
  }
}

/**
 * Smooth the snake's recent mouse positions ({x, y, w}: w = width there) into many
 * short pieces, so the ribbon curves instead of showing a corner at every sample.
 * Straight to the midpoint of the first piece; then each position becomes the control
 * point of a curve from the midpoint before it to the midpoint after it (widths are
 * blended the same way); finally straight to the last position.
 */
function snakeSamples(pts) {
  const n = pts.length;
  if (n < 3) return pts.map((p) => ({ ...p }));
  const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, w: (p.w + q.w) / 2 });
  const out = [{ ...pts[0] }, mid(pts[0], pts[1])];
  const STEPS = 4;
  for (let i = 1; i + 1 < n; i++) {
    const a = out[out.length - 1];
    const c = pts[i];
    const b = mid(pts[i], pts[i + 1]);
    for (let k = 1; k <= STEPS; k++) {
      const t = k / STEPS;
      const m = 1 - t;
      out.push({
        x: m * m * a.x + 2 * m * t * c.x + t * t * b.x,
        y: m * m * a.y + 2 * m * t * c.y + t * t * b.y,
        w: m * m * a.w + 2 * m * t * c.w + t * t * b.w,
      });
    }
  }
  out.push({ ...pts[n - 1] });
  return out;
}

export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {import('./model.js').Graph} graph
   * @param {import('./view.js').View} view
   * @param {() => object} getOverlay  transient UI state (selection, tool previews)
   */
  constructor(canvas, graph, view, getOverlay) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.graph = graph;
    this.view = view;
    this.getOverlay = getOverlay;
    /** Called after every draw (used to keep the label popup attached to its line while panning/zooming). */
    this.onDraw = null;
    this.dpr = 1;
    this._queued = false;

    graph.subscribe(() => this.requestRedraw());
    // Watch the canvas's own box, not just the window: its size also changes when
    // the toolbar grows, the layout shifts, or the browser zoom changes. If the
    // bitmap ever differs from the on-screen size, the browser stretches it and
    // everything is drawn in the wrong place relative to the mouse. (The observer
    // also fires once right after observe(), which does the first sizing.)
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  /** Match the canvas bitmap size to its on-screen size × pixel ratio. */
  resize() {
    this.dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(rect.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * this.dpr));
    this.requestRedraw();
  }

  requestRedraw() {
    if (this._queued) return;
    this._queued = true;
    requestAnimationFrame(() => {
      this._queued = false;
      this.draw();
    });
  }

  /**
   * Dots at every multiple of the grid spacing in world space, only across the
   * visible area. The dots are one batched path (one fill call), which is what
   * keeps a big grid cheap.
   */
  drawGrid(w, h) {
    const { ctx, view } = this;
    const g = theme.grid;
    const s = gridSpacing(view.scale);

    const topLeft = view.screenToWorld({ x: 0, y: 0 });
    const bottomRight = view.screenToWorld({ x: w, y: h });
    const r = g.dotRadiusPx / view.scale; // constant size on screen at any zoom
    ctx.fillStyle = g.dotColor;
    ctx.beginPath();
    // Loop over whole-number multiples (not x += s) so rounding error can't accumulate.
    for (let i = Math.floor(topLeft.x / s); i <= Math.ceil(bottomRight.x / s); i++) {
      for (let j = Math.floor(topLeft.y / s); j <= Math.ceil(bottomRight.y / s); j++) {
        ctx.moveTo(i * s + r, j * s);
        ctx.arc(i * s, j * s, r, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  }

  draw() {
    const { ctx, graph, view, dpr } = this;
    // Size in CSS pixels, taken from the bitmap itself so every pixel of it is
    // always painted (resize() keeps bitmap = on-screen size × dpr).
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    // Transient state: { group, selectedEdges, labelEdge, dragFrom, dragTo, hoverTarget,
    //                    lassoPath, trimPath, inkPreview, erasePreview, hiddenFills,
    //                    faceHover, faceHoverColor, faceHoverOpacity, eraserRing, laserDot, laserLines }
    const o = this.getOverlay() ?? {};

    // --- screen space: background ---
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = theme.canvas.background;
    ctx.fillRect(0, 0, w, h);

    // --- world space: everything below ---
    ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.tx, dpr * view.ty);

    this.drawGrid(w, h);

    // Face fills (paint bucket), under everything else of the drawing. A fill the
    // eraser is passing through right now is already hidden (o.hiddenFills).
    const hidden = o.hiddenFills ?? new Set();
    const fills = graph.fills.length ? resolveFills(graph) : new Map();
    for (const fill of graph.fills) {
      const face = fills.get(fill.id);
      if (!face || hidden.has(fill.id)) continue;
      ctx.globalAlpha = fill.opacity;
      ctx.fillStyle = fill.color;
      traceFace(ctx, face);
      ctx.fill('evenodd'); // holes (drawings nested inside the face) stay clear
    }
    ctx.globalAlpha = 1;
    // The face the paint bucket would fill: a faint preview of the fill in the
    // bucket's color, and a dashed outline.
    if (o.faceHover) {
      traceFace(ctx, o.faceHover);
      ctx.globalAlpha = (o.faceHoverOpacity ?? 0.35) * 0.5;
      ctx.fillStyle = o.faceHoverColor ?? theme.bucket.color;
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      ctx.setLineDash([6 / view.scale, 4 / view.scale]);
      ctx.strokeStyle = theme.select.handleStroke;
      ctx.lineWidth = 1.5 / view.scale;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const t = theme.node;

    // Soft halo behind each selected edge, and behind the edge whose label popup is
    // open. A thick line gets a wider halo, so some halo always shows around it.
    for (const id of new Set([...(o.selectedEdges ?? []), o.labelEdge])) {
      const e = id != null ? graph.getEdge(id) : null;
      if (!e) continue;
      ctx.strokeStyle = theme.select.edgeHaloColor;
      ctx.lineWidth = Math.max(theme.select.edgeHaloWidth, edgeWidth(e) + 6);
      ctx.lineCap = 'round';
      tracePath(ctx, graph.edgeShape(e));
      ctx.stroke();
      ctx.lineCap = 'butt';
    }

    // Edges first so nodes sit on top of line ends.
    for (const e of graph.edges) {
      const shape = graph.edgeShape(e);
      const color = e.color;
      ctx.strokeStyle = color;
      ctx.lineWidth = edgeWidth(e);
      ctx.setLineDash(theme.edge.dashes[e.lineType] ?? []);
      tracePath(ctx, shape);
      ctx.stroke();

      // Arrowhead in the MIDDLE of the edge: a filled triangle centered on the
      // edge's midpoint (measured along the curve), pointing the way the edge
      // runs, from its `from` node toward its `to` node (see midArrowCorners).
      if (e.directed) {
        const [a, b, c] = midArrowCorners(shape, ...arrowSize(e));
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineTo(c.x, c.y);
        ctx.closePath();
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
    ctx.setLineDash([]);

    // Rubber-band preview line while the line tool is dragging.
    if (o.dragFrom != null) {
      const from = graph.getNode(o.dragFrom);
      ctx.save();
      ctx.strokeStyle = theme.preview.stroke;
      ctx.lineWidth = theme.preview.strokeWidth;
      ctx.setLineDash(theme.preview.dash);
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(o.dragTo.x, o.dragTo.y);
      ctx.stroke();
      ctx.restore();
    }

    // Nodes. Each has its own radius, and its label's font size is always a fixed
    // fraction of it, so the text scales with the circle.
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const n of graph.nodes) {
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
      ctx.fillStyle = n.fill;
      ctx.fill();
      ctx.strokeStyle = n.stroke;
      ctx.lineWidth = t.strokeWidth;
      ctx.stroke();
      ctx.font = `${n.radius * t.labelFontRatio}px ${t.fontFamily}`;
      ctx.fillStyle = contrastText(n.fill); // white on dark fills, so the label stays readable
      ctx.fillText(n.label, n.x, n.y);
    }

    // Highlighter ink, drawn OVER the graph like a real marker over print.
    if (graph.marks.length > 0 || o.inkPreview || o.erasePreview) this.drawInk(o.inkPreview, o.erasePreview);

    // Edge labels: text running along its edge, beside it. Drawn over the nodes so a
    // label is never hidden, with a thin halo so it stays readable over the grid.
    const lab = theme.edge.label;
    ctx.font = `${lab.fontSize}px ${lab.fontFamily}`;
    ctx.lineJoin = 'round';
    for (const e of graph.edges) {
      // A directed edge's arrowhead sits at the middle too: the label moves out by
      // half the head's width so the two don't touch.
      const at = graph.edgeLabelPlacement(e, lab.offset + (e.directed ? arrowSize(e)[1] / 2 : 0));
      if (!at) continue;
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.rotate(at.angle);
      ctx.strokeStyle = lab.haloColor;
      ctx.lineWidth = lab.haloWidth;
      ctx.strokeText(e.label, 0, 0);
      ctx.fillStyle = lab.color;
      ctx.fillText(e.label, 0, 0);
      ctx.restore();
    }
    ctx.lineJoin = 'miter';

    // Highlight rings drawn last, on top.
    const ring = (id, color, width) => {
      const n = graph.getNode(id);
      if (!n) return;
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.radius + 3, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    if (o.group) for (const id of o.group) ring(id, theme.select.ringColor, theme.select.ringWidth);
    if (o.dragFrom != null) ring(o.dragFrom, theme.preview.sourceHighlight, theme.preview.highlightWidth);
    if (o.hoverTarget != null) ring(o.hoverTarget, theme.preview.targetHighlight, theme.preview.highlightWidth);

    // The bend handles: round knobs on the selected line — only when exactly ONE
    // line is selected (several selected lines have no handles), and not on loops.
    // An ordinary line has one, at its middle; a three-point line has its three
    // (when they are toggled on). Sizes are divided by the zoom so the knobs are
    // the same size on screen at any zoom.
    if (o.selectedEdges?.size === 1) {
      const e = graph.getEdge(o.selectedEdges.values().next().value);
      for (const h of e ? graph.edgeHandles(e) : []) {
        ctx.beginPath();
        ctx.arc(h.x, h.y, theme.select.handleRadiusPx / view.scale, 0, Math.PI * 2);
        ctx.fillStyle = theme.select.handleFill;
        ctx.fill();
        ctx.strokeStyle = theme.select.handleStroke;
        ctx.lineWidth = theme.select.handleWidthPx / view.scale;
        ctx.stroke();
      }
    }

    // The lasso loop. Closed automatically back to its start, translucent inside.
    // Widths and dashes are divided by the zoom so they look the same at any zoom.
    if (o.lassoPath && o.lassoPath.length > 1) {
      ctx.beginPath();
      ctx.moveTo(o.lassoPath[0].x, o.lassoPath[0].y);
      for (const p of o.lassoPath) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fillStyle = theme.lasso.fill;
      ctx.fill();
      ctx.strokeStyle = theme.lasso.stroke;
      ctx.lineWidth = theme.lasso.widthPx / view.scale;
      ctx.setLineDash(theme.lasso.dashPx.map((d) => d / view.scale));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // The trim swipe, drawn as a snake: a smooth ribbon through the recent mouse
    // positions, as wide as theme.trim.pathWidthPx at the head and narrowing to a point
    // at the oldest end. A position's width depends on how old it is (see theme.trim).
    if (o.trimPath && o.trimPath.length > 0) {
      this.drawSnake(o.trimPath, {
        widthPx: theme.trim.pathWidthPx,
        tailMs: theme.trim.tailMs,
        taper: theme.trim.taper,
        color: theme.trim.pathColor,
      });
    }

    // The laser pointer: its lines (each a soft glow under a bright core, faded as a
    // whole by its alpha), then the glowing dot at the cursor. Sizes are in screen
    // pixels so they read the same at any zoom. Drawn last: above everything.
    if (o.laserLines?.length) {
      const L = theme.laser;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = L.lineColor;
      ctx.fillStyle = L.lineColor;
      for (const line of o.laserLines) {
        for (const [widthPx, alpha] of [[L.glowWidthPx, 0.22], [L.lineWidthPx, 1]]) {
          ctx.globalAlpha = alpha * line.alpha;
          ctx.lineWidth = widthPx / view.scale;
          traceStroke(ctx, line.points, widthPx / view.scale);
        }
      }
      ctx.globalAlpha = 1;
      ctx.lineCap = 'butt';
      ctx.lineJoin = 'miter';
    }
    // The eraser's size ring (it replaces the cursor): a dark circle with a light
    // inner rim, so it shows on both white canvas and dark ink.
    if (o.eraserRing) {
      const { x, y, r } = o.eraserRing;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 3 / view.scale;
      ctx.stroke();
      ctx.strokeStyle = theme.eraser.cursorColor;
      ctx.lineWidth = 1.2 / view.scale;
      ctx.stroke();
    }
    if (o.laserDot) {
      const L = theme.laser;
      const glowR = L.glowRadiusPx / view.scale;
      ctx.beginPath();
      ctx.arc(o.laserDot.x, o.laserDot.y, glowR, 0, Math.PI * 2);
      ctx.fillStyle = L.glow;
      ctx.fill();
      ctx.beginPath();
      ctx.arc(o.laserDot.x, o.laserDot.y, L.coreRadiusPx / view.scale, 0, Math.PI * 2);
      ctx.fillStyle = L.core;
      ctx.fill();
    }

    this.onDraw?.();
  }

  /**
   * Highlighter ink, painted in order on a layer of its own, which is then laid
   * over the drawing. Pen strokes paint normally (each with its own opacity, set as
   * the layer's alpha for that ONE stroke, so a stroke crossing itself doesn't
   * darken where it overlaps — two different strokes do, as real marker does).
   * Erase marks paint with 'destination-out': they punch holes through the ink
   * already on the layer, i.e. the ink made BEFORE them, while ink made later draws
   * over the spot normally. Doing this on a separate layer keeps the eraser from
   * punching holes in the grid, edges and nodes below.
   *
   * Speed: repainting every stroke on every frame is what made drawing stutter
   * (it took most of a frame with a few dozen strokes on a high-DPI screen). So
   * the layer of FINISHED ink is kept, and repainted only when the ink, the view
   * or the canvas size changes. Per frame there is just one copy of it, plus:
   *   * the stroke being drawn, painted straight onto the screen on top — exactly
   *     what adding it to the layer would show, since it is the newest ink;
   *   * the eraser's rub-out in progress, punched into the kept layer itself.
   *     Rubbing out twice is the same as once, so re-punching the growing path
   *     each frame is harmless; the layer is repainted properly once the rub-out
   *     is committed (the ink changed) or abandoned (marked stale below).
   */
  drawInk(penPreview, erasePreview) {
    const { ctx, canvas, view, dpr, graph } = this;
    if (!this.inkLayer) {
      this.inkLayer = document.createElement('canvas');
      this.inkCtx = this.inkLayer.getContext('2d');
    }
    const layer = this.inkLayer;
    const c = this.inkCtx;
    const setView = () => c.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.tx, dpr * view.ty);
    // What the kept layer shows; any difference means it must be repainted. The
    // marks array is replaced on every removal/undo and only grows on additions,
    // so (array, length) identifies its contents.
    const key = [graph.marks, graph.marks.length, view.scale, view.tx, view.ty, canvas.width, canvas.height];
    const k = this._inkKey;
    const fresh = k && !this._inkStale && key.every((v, i) => v === k[i]);
    if (!fresh) {
      if (layer.width !== canvas.width || layer.height !== canvas.height) {
        layer.width = canvas.width;
        layer.height = canvas.height;
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, layer.width, layer.height);
      setView();
      for (const m of graph.marks) paintInk(c, m);
      this._inkKey = key;
      this._inkStale = false;
    }
    if (erasePreview) {
      setView();
      paintInk(c, erasePreview);
      this._inkStale = true; // until the rub-out is committed or abandoned
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
    if (penPreview) {
      paintInk(ctx, penPreview);
      ctx.globalAlpha = 1;
    }
  }

  /**
   * A snake: a smooth ribbon through timed positions [{x, y, t}], `widthPx` wide
   * (screen pixels) at the newest end and narrowing to a point as positions approach
   * `tailMs` old. Used by the Trim swipe and the laser pointer's trail.
   */
  drawSnake(path, { widthPx, tailMs, taper, color }) {
    const { ctx, view } = this;
    const now = performance.now();
    const maxW = widthPx / view.scale;
    const pts = path.map((p) => ({
      x: p.x,
      y: p.y,
      w: maxW * Math.pow(Math.max(0, 1 - (now - p.t) / tailMs), taper),
    }));
    const ribbon = snakeSamples(pts);
    ctx.fillStyle = color;
    ctx.beginPath();
    const left = [];
    const right = [];
    for (let j = 0; j < ribbon.length; j++) {
      // Direction of travel here, from the neighbours on either side.
      const prev = ribbon[Math.max(0, j - 1)];
      const next = ribbon[Math.min(ribbon.length - 1, j + 1)];
      let tx = next.x - prev.x;
      let ty = next.y - prev.y;
      const len = Math.hypot(tx, ty);
      if (len > 1e-9) {
        tx /= len;
        ty /= len;
      } else if (j > 0) {
        ({ tx, ty } = ribbon[j - 1]);
      } else {
        tx = 1;
        ty = 0;
      }
      ribbon[j].tx = tx;
      ribbon[j].ty = ty;
      const h = ribbon[j].w / 2;
      left.push({ x: ribbon[j].x - ty * h, y: ribbon[j].y + tx * h });
      right.push({ x: ribbon[j].x + ty * h, y: ribbon[j].y - tx * h });
    }
    ctx.moveTo(left[0].x, left[0].y);
    for (const p of left) ctx.lineTo(p.x, p.y);
    for (let j = right.length - 1; j >= 0; j--) ctx.lineTo(right[j].x, right[j].y);
    ctx.closePath();
    ctx.fill();
    // A round head.
    const head = ribbon[ribbon.length - 1];
    ctx.beginPath();
    ctx.arc(head.x, head.y, head.w / 2, 0, Math.PI * 2);
    ctx.fill();
  }
}
