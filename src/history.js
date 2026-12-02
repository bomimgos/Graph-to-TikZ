// history.js — undo / redo.
//
// Idea: remember what the graph looked like BEFORE each user action. Undo puts
// that picture back (and keeps the current one for redo). Whole-graph snapshots
// are simple and can't get out of sync the way "reverse this edit" bookkeeping
// can; at the sizes this editor deals with they are also cheap.
//
// What counts as ONE step is the important part:
//   * run(fn)        one atomic action (add a node, snap, generate a graph...)
//   * begin()/end()  a gesture made of many small changes (dragging a node fires
//                    a change on every mouse move, but should undo as one move)
//   * run(fn, {coalesceKey})
//                    repeated edits of the same thing within a second fold into
//                    the previous step (typing a label, dragging a color picker)
// An action that changes nothing leaves no step, so Undo never "does nothing".
// Selection, the lasso group, pan and zoom are not part of history.

const COALESCE_MS = 1000;

export class History {
  /**
   * @param {import('./model.js').Graph} graph
   * @param {number} limit  how many steps to remember (oldest are forgotten)
   */
  constructor(graph, limit = 200) {
    this.graph = graph;
    this.limit = limit;
    this.undoStack = []; // snapshots from before each step, oldest first
    this.redoStack = [];
    this._open = null; // the gesture in progress, if any: { before, version }
    this._lastKey = null;
    this._lastTime = 0;
    this._listeners = new Set();
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  subscribe(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }
  _notify() {
    for (const fn of this._listeners) fn();
  }

  /** Start a multi-change gesture. Pair with end(). */
  begin() {
    if (this._open) return;
    this._open = { before: this.graph.snapshot(), version: this.graph.version };
  }

  /** Finish the gesture: it becomes one undo step if (and only if) it changed something. */
  end() {
    const open = this._open;
    if (!open) return;
    this._open = null;
    if (this.graph.version !== open.version) this._push(open.before, null);
  }

  /** Run `fn` as one undoable step. */
  run(fn, { coalesceKey = null } = {}) {
    if (this._open) {
      fn(); // already inside a gesture: this change belongs to that step
      return;
    }
    const now = performance.now();
    if (coalesceKey && coalesceKey === this._lastKey && now - this._lastTime < COALESCE_MS) {
      fn(); // same thing edited again moments ago: fold into the previous step
      this._lastTime = now;
      return;
    }
    const before = this.graph.snapshot();
    const version = this.graph.version;
    fn();
    if (this.graph.version !== version) this._push(before, coalesceKey);
  }

  _push(before, key) {
    this.undoStack.push(before);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack.length = 0; // a new action ends the "redo" future
    this._lastKey = key;
    this._lastTime = performance.now();
    this._notify();
  }

  undo() {
    if (this._open || !this.canUndo) return false;
    this.redoStack.push(this.graph.snapshot());
    this.graph.restore(this.undoStack.pop());
    this._lastKey = null;
    this._notify();
    return true;
  }

  redo() {
    if (this._open || !this.canRedo) return false;
    this.undoStack.push(this.graph.snapshot());
    this.graph.restore(this.redoStack.pop());
    this._lastKey = null;
    this._notify();
    return true;
  }
}
