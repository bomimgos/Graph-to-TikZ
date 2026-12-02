// ui-state.js — state about what the user is doing, NOT about the graph itself.
// The selection lives here instead of in the model because it should never show
// up in saved files or in the TikZ export.
//
// The selection is a set of nodes AND a set of edges — either may be empty, and
// they may be filled together (a lasso can catch both). Whatever it is, the
// properties window shows it.

import { theme } from './theme.js';

export class UIState {
  constructor() {
    /** Selected node ids. Filled by a lasso or by right-clicking a node. */
    this.group = new Set();
    /** Selected edge ids. Filled by a lasso or by (shift+)right-clicking an edge. */
    this.edges = new Set();
    /**
     * The Line tool's menu. dotted / directed: what NEW lines look like (both can
     * be on: a dotted arrow). loop: a plain click on a node adds a loop to it.
     * (Settings, not part of the graph or of undo.)
     */
    this.lineStyle = { dotted: false, directed: false, loop: false };
    /** Dragging a line's bend handle locks it to the (invisible) snap lattice. */
    this.snapCurve = true;
    /**
     * The floating cell's tool settings (set in its flyout). What NEW ink, erasing
     * and fills will be like; settings, not part of the graph or of undo.
     */
    this.pen = { color: theme.marker.color, width: theme.marker.width, opacity: theme.marker.opacity };
    this.eraser = { mode: theme.eraser.mode, size: theme.eraser.size };
    this.bucket = { color: theme.bucket.color, opacity: theme.bucket.opacity };
    this._listeners = new Set();
  }

  /** Change the settings of one of the cell's tools: which = 'pen' | 'eraser' | 'bucket'. */
  setToolSettings(which, patch) {
    Object.assign(this[which], patch);
    this._emit();
  }

  /**
   * The id of THE selected edge when exactly one is selected, else null. The bend
   * handle and the label popup only make sense on a single line, so they look here.
   */
  get edge() {
    return this.edges.size === 1 ? this.edges.values().next().value : null;
  }

  setLineStyle(patch) {
    Object.assign(this.lineStyle, patch);
    this._emit();
  }

  setSnapCurve(on) {
    if (this.snapCurve === on) return;
    this.snapCurve = on;
    this._emit();
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit() {
    for (const fn of this._listeners) fn();
  }

  /** Select exactly these nodes and edges (both [] clears the whole selection). */
  setSelection(nodeIds, edgeIds) {
    const nextNodes = new Set(nodeIds);
    const nextEdges = new Set(edgeIds);
    const sameSet = (a, b) => a.size === b.size && [...a].every((id) => b.has(id));
    if (sameSet(nextNodes, this.group) && sameSet(nextEdges, this.edges)) return;
    this.group = nextNodes;
    this.edges = nextEdges;
    this._emit();
  }

  /** Select exactly these nodes ([] clears the whole selection). Drops any selected edges. */
  setGroup(ids) {
    this.setSelection(ids, []);
  }

  /** Select one edge alone. Drops any selected nodes. */
  selectEdge(id) {
    this.setSelection([], [id]);
  }

  clear() {
    this.setSelection([], []);
  }
}
