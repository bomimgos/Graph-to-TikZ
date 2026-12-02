// importer.js — turn a picture of a graph (a screenshot from a textbook, say) into nodes
// and edges on the canvas.
//
// Three ways in: paste an image (Ctrl/Cmd+V), drop an image file on the canvas, or use the
// Import button (a file chooser). All three end in importImage(), which
//   1. decodes the picture (shrunk to at most MAX_SIDE pixels on its longer side),
//   2. reads it (imageread.js: nodes, edges, bends, arrow directions, names, weights),
//   3. scales the result so a typical node is as big as a normal new node,
//   4. adds it as ONE undo step, in free space, and leaves the new nodes selected.
//
// Nothing here guesses. What imageread.js could not read it leaves blank, and so do we.

import { curveForMidpoint } from './edgeshape.js';
import { findFreeCenter } from './placement.js';
import { GAP } from './generators.js';
import { RADIUS_MIN, RADIUS_MAX } from './model.js';
import { isDialogOpen } from './dialog.js';
import { showToast } from './toast.js';

/** A bent edge in the picture is drawn bent only if it bulges at least this many pixels (of the picture). */
const MIN_BEND_PX = 2.5;
/** Nodes whose size is within this fraction of the standard size are given exactly the standard size. */
const SNAP_RADIUS = 0.15;
/** Largest width or height (world units) an imported graph may have; bigger pictures are shrunk to fit. */
const MAX_EXTENT = 1600;

/** Load an image file/blob as ImageData, shrunk so its longer side is at most `maxSide`. */
export async function decodeImage(blob, maxSide) {
  const bitmap = await createImageBitmap(blob);
  const k = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k));
  const h = Math.max(1, Math.round(bitmap.height * k));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; // transparent pictures are read as drawn on white paper
  g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return g.getImageData(0, 0, w, h);
}

/**
 * Where everything goes, in world units: node positions relative to the middle of the
 * picture's graph, the radius of each node, and the size of the whole thing. Pure
 * function of what the reader found, so it can be tested without a canvas.
 */
export function layoutFromReading(reading, standardRadius) {
  const radii = reading.nodes.map((n) => n.r).sort((a, b) => a - b);
  const median = radii[radii.length >> 1] || standardRadius;
  let k = standardRadius / median;

  const extent = (scale) => {
    const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const n of reading.nodes) {
      b.minX = Math.min(b.minX, (n.x - n.r) * scale);
      b.maxX = Math.max(b.maxX, (n.x + n.r) * scale);
      b.minY = Math.min(b.minY, (n.y - n.r) * scale);
      b.maxY = Math.max(b.maxY, (n.y + n.r) * scale);
    }
    for (const e of reading.edges) {
      b.minX = Math.min(b.minX, e.apex.x * scale);
      b.maxX = Math.max(b.maxX, e.apex.x * scale);
      b.minY = Math.min(b.minY, e.apex.y * scale);
      b.maxY = Math.max(b.maxY, e.apex.y * scale);
    }
    return b;
  };
  let b = extent(k);
  const big = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  if (big > MAX_EXTENT) {
    k *= MAX_EXTENT / big;
    b = extent(k);
  }
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const nodes = reading.nodes.map((n) => {
    let r = n.r * k;
    if (Math.abs(r - standardRadius) <= SNAP_RADIUS * standardRadius) r = standardRadius;
    return { x: n.x * k - cx, y: n.y * k - cy, radius: Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, Math.round(r))) };
  });
  const edges = reading.edges.map((e) => ({
    bend: Math.abs(e.h) > MIN_BEND_PX ? { x: e.apex.x * k - cx, y: e.apex.y * k - cy } : null,
  }));
  return { nodes, edges, size: { w: b.maxX - b.minX, h: b.maxY - b.minY }, scale: k };
}

/**
 * Add what was read from a picture to the graph, as one undo step, in free space near
 * `preferred` (world coordinates). Returns the ids of the new nodes and a summary.
 */
export function addReadingToGraph(graph, history, reading, preferred) {
  const lay = layoutFromReading(reading, graph.defaults.node.radius);
  const free = findFreeCenter(graph.componentBounds(), lay.size, preferred, GAP);
  const ids = [];
  const summary = { nodes: 0, edges: 0, bent: 0, directed: 0, nodeNames: 0, nodesUnnamed: 0, edgeLabels: 0, skipped: 0 };
  history.run(() => {
    reading.nodes.forEach((n, i) => {
      const p = lay.nodes[i];
      const node = graph.addNode(free.x + p.x, free.y + p.y);
      // A new node would be numbered automatically; here a name that was not read stays blank.
      graph.updateNode(node.id, { label: n.text ?? '', radius: p.radius });
      ids.push(node.id);
      summary.nodes++;
      if (n.text) summary.nodeNames++;
      else if (n.hadText) summary.nodesUnnamed++;
    });
    reading.edges.forEach((e, i) => {
      const from = ids[e.directed === 'ba' ? e.b : e.a];
      const to = ids[e.directed === 'ba' ? e.a : e.b];
      const style = { directed: Boolean(e.directed), label: e.text ?? '' };
      const added = graph.addEdge(from, to, style);
      if (!added) {
        summary.skipped++; // more than the editor allows between one pair
        return;
      }
      summary.edges++;
      if (e.directed) summary.directed++;
      if (e.text) summary.edgeLabels++;
      const bend = lay.edges[i].bend;
      if (bend) {
        graph.updateEdge(added.id, { curve: curveForMidpoint(graph.getNode(from), graph.getNode(to), { x: free.x + bend.x, y: free.y + bend.y }) });
        summary.bent++;
      }
    });
  });
  const bounds = { minX: free.x - lay.size.w / 2, maxX: free.x + lay.size.w / 2, minY: free.y - lay.size.h / 2, maxY: free.y + lay.size.h / 2 };
  return { ids, summary, bounds };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One sentence for the toast: what was found, and what was left blank. */
export function describeSummary(s) {
  const parts = [`Imported ${plural(s.nodes, 'node')} and ${plural(s.edges, 'edge')}`];
  const extras = [];
  if (s.directed) extras.push(plural(s.directed, 'arrow'));
  if (s.bent) extras.push(`${s.bent} curved`);
  if (s.nodeNames) extras.push(`${plural(s.nodeNames, 'name')} read`);
  if (s.edgeLabels) extras.push(plural(s.edgeLabels, 'edge label') + ' read');
  if (extras.length) parts.push(`(${extras.join(', ')})`);
  let text = parts.join(' ');
  if (s.nodesUnnamed) text += `. ${plural(s.nodesUnnamed, 'name')} left blank (not sure enough to read)`;
  if (s.skipped) text += `. ${plural(s.skipped, 'edge')} skipped (the editor allows 5 between two nodes)`;
  return text + '. Ctrl+Z undoes it.';
}

/**
 * Build everything the page needs: the Import button's action, and the paste / drop
 * handlers. `ctx` is the editor context ({ graph, view, ui, history, canvas, requestRedraw }).
 */
export function createImporter(ctx) {
  let busy = false;

  async function importImage(blob) {
    if (busy) return null;
    busy = true;
    try {
      showToast('Reading the picture…', 60000);
      await new Promise((r) => setTimeout(r, 30)); // let the toast paint before the heavy part
      const { readGraphImage, MAX_SIDE } = await import('./imageread.js');
      const img = await decodeImage(blob, MAX_SIDE);
      const reading = await readGraphImage(img);
      if (reading.nodes.length === 0) {
        showToast('No graph found in that picture: it looks for circles joined by lines');
        return null;
      }
      const { graph, view, ui, history, canvas } = ctx;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const preferred = view.screenToWorld({ x: w / 2, y: h / 2 });
      const { ids, summary, bounds } = addReadingToGraph(graph, history, reading, preferred);
      ui.setGroup(ids);
      view.reveal(bounds, w, h, 40);
      ctx.requestRedraw();
      showToast(describeSummary(summary), 7000);
      return { reading, summary, ids };
    } catch (err) {
      console.error(err);
      showToast('Could not read that picture');
      return null;
    } finally {
      busy = false;
    }
  }

  // A hidden file chooser, opened by the toolbar button.
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.hidden = true;
  input.setAttribute('aria-label', 'Choose a picture of a graph to import');
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = ''; // so choosing the same file again still fires "change"
    if (file) importImage(file);
  });
  document.body.appendChild(input);

  const imageIn = (dataTransfer) => {
    const files = [...(dataTransfer?.files ?? [])];
    return files.find((f) => f.type.startsWith('image/')) ?? null;
  };
  const typingInField = (t) =>
    (t instanceof HTMLInputElement && t.type !== 'checkbox' && t.type !== 'radio' && t.type !== 'file') ||
    t instanceof HTMLTextAreaElement ||
    t instanceof HTMLSelectElement ||
    (t instanceof HTMLElement && t.isContentEditable);

  // Ctrl/Cmd+V with an image on the clipboard. Pasting text into a field is left alone.
  window.addEventListener('paste', (e) => {
    if (isDialogOpen() || typingInField(e.target)) return;
    const file = imageIn(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    importImage(file);
  });

  // Dropping an image file on the canvas.
  const stage = document.getElementById('stage');
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  stage.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    stage.classList.add('drop-target');
  });
  stage.addEventListener('dragleave', (e) => {
    if (e.target === stage || !stage.contains(e.relatedTarget)) stage.classList.remove('drop-target');
  });
  stage.addEventListener('drop', (e) => {
    stage.classList.remove('drop-target');
    if (!hasFiles(e)) return;
    e.preventDefault();
    const file = imageIn(e.dataTransfer);
    if (file) importImage(file);
    else showToast('That is not a picture file');
  });

  const action = {
    id: 'import',
    label: 'Import screenshot',
    glyph: 'I',
    title: 'Import a screenshot of a graph: choose a picture file, or just paste (Ctrl+V) or drop one here. It becomes nodes and lines you can edit.',
    run: () => input.click(),
  };
  return { action, importImage, input };
}
