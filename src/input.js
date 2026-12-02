// input.js — turns raw mouse/wheel events into actions.
//
//   LEFT button   Hands the gesture to the active tool, EXCEPT that in tools which
//                 set `movesNodes` (Lasso, Node), pressing on a node and dragging
//                 moves that node instead (or the whole selection, if the node is
//                 part of it). Line and Trim keep left-drag for their own gestures.
//   RIGHT button  A click (press and release without moving) on a node opens its
//                 properties, on an edge opens the edge's, on empty space closes
//                 the window. Works in every tool. Dragging with it does nothing.
//                 Shift+click on a node or an edge adds it to / removes it from
//                 the selection (nodes and edges may be selected together).
//   HANDLE        Whatever the tool, pressing on the round handle in the middle of the
//                 selected line and dragging it bends the line (see bendTarget below).
//   MIDDLE button Drag to pan the canvas.
//   WHEEL         Zoom toward the cursor.
//
// Only one gesture runs at a time, and it is owned by the button that started
// it: that button's release ends it, and other buttons are ignored meanwhile.
// All positions handed to tools/model are converted to WORLD coordinates here.

import { theme } from './theme.js';
import { snapPoint } from './grid.js';

const CLICK_SLOP_PX = 5; // a right-button press that moves less than this is a click, not a drag

export function attachInput(canvas, ctx, getTool) {
  const { graph, view, ui, history } = ctx;
  let gesture = null; // { kind: 'tool' | 'move' | 'bend' | 'pan' | 'context', button, ...extra }

  const screenPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // Right-click normally opens the browser's menu; we use it for properties.
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  // Stops the browser's middle-click "autoscroll" mode.
  canvas.addEventListener('mousedown', (e) => {
    if (e.button === 1) e.preventDefault();
  });

  // Right-click: select what is under the cursor, so the properties window shows it.
  // With Shift held it instead ADDS the node or edge to the selection, or removes
  // it if it is already in (so Shift+right-click builds up a multi-selection one
  // thing at a time; nodes and edges can be selected together). Shift on empty
  // space leaves the selection alone: a miss shouldn't throw away what you have
  // built up.
  function contextClick(world, additive) {
    const node = graph.nodeAt(world.x, world.y);
    const edge = node ? null : graph.edgeAt(world.x, world.y, theme.select.edgeHitPx / view.scale);
    if (additive) {
      const toggled = (set, id) => {
        const next = new Set(set);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return [...next];
      };
      if (node) ui.setSelection(toggled(ui.group, node.id), [...ui.edges]);
      else if (edge) ui.setSelection([...ui.group], toggled(ui.edges, edge.id));
      return;
    }
    // On something that is already part of a bigger selection, keep the selection
    // (the window is already showing all of it); otherwise select just this one thing.
    const selectedCount = ui.group.size + ui.edges.size;
    if (node) {
      if (!(ui.group.has(node.id) && selectedCount > 1)) ui.setGroup([node.id]);
    } else if (edge) {
      if (!(ui.edges.has(edge.id) && selectedCount > 1)) ui.selectEdge(edge.id);
    } else {
      ui.clear();
    }
  }

  // The selected line's handle under the world point, if close enough to grab:
  // { edge, handle, index } or null (`index` = which of the line's handles; an
  // ordinary line has one, a three-point line three). Closeness is judged on
  // screen, so a handle is as easy to grab zoomed out as zoomed in.
  function handleAt(world) {
    if (ui.edge == null) return null;
    const edge = graph.getEdge(ui.edge);
    if (!edge) return null;
    let best = null;
    graph.edgeHandles(edge).forEach((handle, index) => {
      const d = Math.hypot(handle.x - world.x, handle.y - world.y) * view.scale;
      if (d <= theme.select.handleHitPx && (!best || d < best.d)) best = { edge, handle, index, d };
    });
    return best;
  }

  // Where the dragged handle should go for a mouse at `world`. With snapping on
  // it jumps to the nearest point of the snap lattice (the visible dots and the
  // invisible points halfway between them). With it off it follows the mouse, but
  // keeps the small gap there was between where you grabbed it and its center, so
  // that merely grabbing it never moves it.
  function bendTarget(world, grab) {
    if (ui.snapCurve) return snapPoint(world, view);
    return { x: world.x + grab.x, y: world.y + grab.y };
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (gesture) return;
    const screen = screenPoint(e);
    const world = view.screenToWorld(screen);

    // The floating cell's tools (laser, highlighter, eraser, bucket) draw over
    // everything, so a selected line's handle doesn't get in their way.
    const grabbed = e.button === 0 && !getTool().dock ? handleAt(world) : null;
    if (grabbed) {
      // The edge keeps its automatic position until the mouse actually moves, so a
      // click on the handle changes nothing (and records no undo step).
      gesture = {
        kind: 'bend',
        button: 0,
        id: grabbed.edge.id,
        index: grabbed.index, // which handle: meaningful on a three-point line
        points: !!grabbed.edge.curve?.points,
        grab: { x: grabbed.handle.x - world.x, y: grabbed.handle.y - world.y },
        moved: false,
      };
      history.begin();
    } else if (e.button === 0) {
      const tool = getTool();
      const node = tool.movesNodes ? graph.nodeAt(world.x, world.y) : null;
      if (node) {
        // Grabbing a selected node drags the whole selection; any other node drags alone.
        // Moving is described as "where everything STARTED, plus how far the mouse
        // has travelled", which keeps a group rigid and means a node never jumps
        // to center itself under the cursor.
        const ids = ui.group.has(node.id) ? [...ui.group] : [node.id];
        const origins = ids.map((id) => {
          const m = graph.getNode(id);
          return { id, x: m.x, y: m.y };
        });
        gesture = { kind: 'move', button: 0, start: world, origins };
        // A drag changes the graph on every mouse move but should undo as ONE move.
        // (If the mouse never actually moves, no step is recorded.)
        history.begin();
      } else {
        gesture = { kind: 'tool', button: 0 };
        tool.pointerDown(ctx, world);
      }
    } else if (e.button === 2) {
      gesture = { kind: 'context', button: 2, startScreen: screen, world, additive: e.shiftKey };
    } else if (e.button === 1) {
      e.preventDefault();
      gesture = { kind: 'pan', button: 1, last: screen };
    } else {
      return;
    }
    // Keep receiving events even if the cursor leaves the canvas mid-drag.
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', (e) => {
    const screen = screenPoint(e);
    const world = view.screenToWorld(screen);
    if (gesture?.kind === 'tool') {
      // Browsers hand over at most one pointermove per frame, but keep the samples
      // in between ("coalesced" events). A drawing tool wants all of them: without
      // them a fast stroke turns into a few long straight pieces.
      const samples = e.getCoalescedEvents?.() ?? [];
      for (const s of samples.length ? samples : [e]) getTool().pointerMove(ctx, view.screenToWorld(screenPoint(s)));
    } else if (!gesture) {
      getTool().pointerMove(ctx, world);
    } else if (gesture.kind === 'move') {
      const dx = world.x - gesture.start.x;
      const dy = world.y - gesture.start.y;
      // Edges store node ids, not coordinates, so they follow automatically.
      // One call = one change notification, even for a big group.
      graph.moveNodes(gesture.origins.map((o) => ({ id: o.id, x: o.x + dx, y: o.y + dy })));
    } else if (gesture.kind === 'bend') {
      gesture.moved = true;
      const target = bendTarget(world, gesture.grab);
      if (gesture.points) graph.bendEdgePoint(gesture.id, gesture.index, target);
      else graph.bendEdge(gesture.id, target);
    } else if (gesture.kind === 'pan') {
      // Panning works in screen pixels: dragging 40px moves the view 40px.
      view.panBy(screen.x - gesture.last.x, screen.y - gesture.last.y);
      gesture.last = screen;
      ctx.requestRedraw();
    }

    // With nothing in progress, hint that a node can be grabbed.
    if (!gesture) {
      const tool = getTool();
      const grabbable = (!tool.dock && handleAt(world)) || (tool.movesNodes && graph.nodeAt(world.x, world.y));
      const cursor = grabbable ? 'move' : tool.cursor;
      if (canvas.style.cursor !== cursor) canvas.style.cursor = cursor;
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    if (!gesture || e.button !== gesture.button) return;
    const g = gesture;
    gesture = null;
    if (g.kind === 'tool') {
      getTool().pointerUp(ctx, view.screenToWorld(screenPoint(e)));
    } else if (g.kind === 'move') {
      history.end();
    } else if (g.kind === 'bend') {
      history.end();
      // A press and release on the handle without dragging is a click on the line: label it.
      if (!g.moved) ctx.labelPopup?.open(g.id);
    } else if (g.kind === 'context') {
      const s = screenPoint(e);
      if (Math.hypot(s.x - g.startScreen.x, s.y - g.startScreen.y) <= CLICK_SLOP_PX) contextClick(g.world, g.additive);
    }
  });

  // The pointer left the canvas: tools that show something under the cursor (the
  // laser dot, the eraser's ring, the bucket's face outline) hide it.
  canvas.addEventListener('pointerleave', () => {
    if (!gesture) getTool().pointerLeave?.(ctx);
  });

  canvas.addEventListener('pointercancel', () => {
    if (gesture?.kind === 'tool') getTool().cancel(ctx);
    else if (gesture?.kind === 'move' || gesture?.kind === 'bend') history.end();
    gesture = null;
  });

  // passive:false is required, otherwise preventDefault() is ignored and the
  // page itself would scroll or zoom along with the canvas.
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16; // lines -> pixels
      else if (e.deltaMode === 2) dy *= 400; // pages -> pixels
      // Exponential, so equal scroll amounts always give equal *ratios*
      // (zooming in then out by the same amount returns exactly to where you were).
      // Scroll up (negative deltaY) zooms in.
      view.zoomAt(screenPoint(e), Math.exp(-dy * view.zoomSpeed));
      ctx.requestRedraw();
    },
    { passive: false }
  );

  return {
    /** Abandon the current gesture (called when the active tool changes). */
    reset() {
      if (gesture?.kind === 'move' || gesture?.kind === 'bend') history.end();
      gesture = null;
    },
  };
}
