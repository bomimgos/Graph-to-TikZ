// theme.js — every visual constant for the canvas lives here, so restyling never touches logic.
// (Page chrome — toolbar, side panel, dialogs — is styled in style.css.)
// Values are placeholders for now; change freely.
// Sizes are in WORLD units (they scale with zoom) unless the name ends in "Px".
//
// node.radius / node.fill / node.stroke and edge.color / edge.defaultLineType are
// DEFAULTS: they are copied onto each new node/edge, which can then be changed
// individually from the side panel.

export const theme = {
  canvas: {
    background: '#ffffff',
  },

  // Dot grid drawn behind everything. It lives in world space, so it pans and
  // zooms with the graph. Nothing snaps to it unless you press "Snap to grid".
  grid: {
    baseSpacing: 40, // world units between dots at zoom 1
    minSpacingPx: 24, // dots never get closer than this on screen (spacing halves/doubles to keep it)
    dotColor: '#c4c4c4',
    dotRadiusPx: 1.25,
    // "Snap to grid" uses a lattice this many times finer than the visible dots:
    // 1 = only the dots; 2 = also invisible points halfway between them (and at the
    // center of each square). Finer lets symmetric shapes keep their shape.
    snapDivisions: 2,
  },

  node: {
    radius: 16, // circle size; editable per node ("Size" in the panel)
    strokeWidth: 2,
    fill: '#ffffff',
    stroke: '#222222',
    labelColor: '#222222',
    fontFamily: 'sans-serif',
    // The label's font size is always (circle radius × this), so the text scales
    // with the circle: radius 16 gives 14px text.
    labelFontRatio: 0.875,
  },

  edge: {
    // Line thickness presets ("Width" in the panel). Keys must match LINE_WIDTHS
    // in model.js. Values are world units (like node.strokeWidth).
    widths: { thin: 1, normal: 2, thick: 3.5 },
    defaultWidth: 'normal',
    color: '#222222',
    defaultLineType: 'solid',
    defaultDirected: false,
    // Arrowhead of a directed edge: a filled triangle centered on the edge's middle.
    arrow: { length: 14, width: 10 },
    // Where edges go when several join the same two nodes, and what loops look like
    // (see src/edgeshape.js): 2 edges are drawn as parallel lines, 3 to 5 as a fan
    // of curves, and a loop is a teardrop-shaped petal.
    layout: {
      parallelSpacing: 14, // distance between neighbouring edges where they meet a node (for 2 edges: the gap between the lines)
      landFraction: 0.75, // the outermost edge of a group lands within this x the node's radius of its center
      curveStep: 16, // how far each curve bulges beyond its landing points, per step; the next bulges twice as far
      loopScale: 0.9, // loop size: node radius x this
      loopNeck: 0.5, // radians: how wide the loop is where it meets the node (bigger = wider loop)
      loopSpread: 0.75, // radians: how far its sides lean apart on the way out (bigger = rounder)
      loopReach: 3.1, // how tall the loop is, in loop sizes
      loopSpacing: 1.6, // radians between neighbouring loops on one node (squeezed together when there are 5)
    },
    // Edge labels: text that runs along the line, beside it (like TikZ's
    // node[midway, sloped, above]). Sizes are world units, so labels zoom with the drawing.
    label: {
      fontFamily: 'sans-serif',
      fontSize: 13,
      color: '#222222',
      offset: 11, // distance from the line to the CENTER of the text
      haloColor: '#ffffff', // a thin outline behind the letters so they stay readable over dots and other lines
      haloWidth: 3,
    },
    // Dash patterns (on, off, on, off, ...) in world units. Keys must match
    // LINE_TYPES in model.js.
    dashes: {
      solid: [],
      dashed: [10, 6],
      dotted: [2, 6],
    },
  },

  // Feedback while the line tool is dragging.
  preview: {
    stroke: '#888888',
    strokeWidth: 2,
    dash: [6, 4],
    sourceHighlight: '#2a7fff', // node the drag started from
    targetHighlight: '#2aa84a', // valid node under the cursor
    highlightWidth: 3,
  },

  // The selection: selected nodes get a ring, a selected edge gets a halo.
  select: {
    ringColor: '#2a7fff', // ring around each selected node
    ringWidth: 3,
    edgeHaloColor: 'rgba(42, 127, 255, 0.35)', // wide soft line behind a selected edge
    edgeHaloWidth: 9,
    edgeHitPx: 6, // how close (screen pixels) a click must be to an edge to select it
    // The round handle at the middle of a selected line: drag it to bend the line.
    handleRadiusPx: 6,
    handleHitPx: 10, // how close (screen pixels) the mouse must be to grab it
    handleFill: '#ffffff',
    handleStroke: '#2a7fff',
    handleWidthPx: 2,
  },

  // Lasso tool: the loop you draw while dragging.
  lasso: {
    stroke: '#2a7fff',
    fill: 'rgba(42, 127, 255, 0.08)',
    dashPx: [6, 4],
    widthPx: 1.5,
  },

  // Copying the drawing as TikZ (see src/tikz.js).
  export: {
    pxPerCm: 40, // canvas pixels per centimeter of the TikZ picture (40 = one grid-dot spacing)
    // The whole picture is wrapped in \scalebox{scale}{...}, so it drops into a
    // document at a sensible size instead of grid-dot-spacing-sized circles.
    // (\scalebox needs \usepackage{graphicx}, which most documents already load.)
    // 1 = no wrapper.
    scale: 0.4,
  },

  // ---- the floating cell's tools (Laser, Highlighter, Eraser, Paint bucket) ----
  // Their starting settings; the user changes them in the cell's flyout, and the
  // choices are kept while the page is open (ui-state.js), not in undo.

  // Highlighter: freehand ink over the drawing. Part of the drawing (undo, the
  // Eraser and Trash apply), but never part of the TikZ export.
  marker: {
    color: '#ffd43b', // yellow, like a real highlighter
    width: 14, // stroke thickness in world units, so it zooms with the drawing
    widthRange: [2, 48],
    opacity: 0.4,
    // Its own color row: the bright highlighter shades, plus the theme palette.
    swatches: ['#ffd43b', '#69db7c', '#4dabf7', '#f783ac', '#ff922b', '#e03131', '#1971c2', '#000000'],
    minSamplePx: 3, // ignore mouse moves smaller than this (screen px): keeps strokes light
  },

  // Eraser: wipes highlighter ink, never nodes, lines or fills (Trim deletes fills).
  //   stroke mode   — deletes every whole stroke it touches
  //   standard mode — rubs away only the ink under it, like a real eraser
  eraser: {
    mode: 'standard',
    size: 24, // diameter in world units
    sizeRange: [6, 80],
    cursorColor: 'rgba(80, 80, 80, 0.9)', // the outline circle showing where it erases
  },

  // Paint bucket: click inside a face (a region enclosed by lines) to fill it.
  // The unbounded outer face can't be filled.
  bucket: {
    color: '#1971c2',
    opacity: 0.35, // translucent, so the grid and edges read through a fill
  },

  // Laser pointer: a glowing dot that follows the cursor. Holding the button draws
  // a continuous line; when the button lifts, that line fades out slowly as a
  // whole. Purely transient: nothing is stored, nothing is undone.
  laser: {
    core: '#ff3b30',
    coreRadiusPx: 5, // the bright center, in screen pixels (same size at any zoom)
    glow: 'rgba(255, 59, 48, 0.25)',
    glowRadiusPx: 16,
    lineColor: '#ff3b30',
    lineWidthPx: 4, // the line's core, in screen pixels
    glowWidthPx: 12, // a soft halo around the line
    holdMs: 400, // after lifting, the line stays fully visible this long...
    fadeMs: 1600, // ...then fades out over this long
  },

  // Trim tool: anything the swipe touches is deleted at once. The swipe itself is drawn as
  // a "snake": a tail that follows the cursor, thickest at the head, thinning to a point
  // at its end. Each part of the tail lasts `tailMs`, then is gone, so the tail
  // shortens by itself when the cursor slows or stops, and keeps drawing in after you
  // let go until nothing is left.
  trim: {
    pathColor: 'rgba(224, 49, 49, 0.65)',
    pathWidthPx: 6, // thickness at the head, in screen pixels
    tailMs: 350, // how long a piece of the tail stays on the canvas (longer = longer snake)
    taper: 1, // 1 = thins evenly toward the tail; above 1 it stays thick longer, then thins fast; below 1 it thins at once
    hitTolerancePx: 4, // how close a swipe must pass to an edge to cut it, in screen pixels
  },

  // Default colors ("Colors" in the panel): one click paints a node's fill or a
  // line. Each shade is dark enough that a thin line of it reads on the white
  // canvas (so the yellow is a gold, not a lemon).
  palette: [
    { name: 'red', hex: '#e03131' },
    { name: 'orange', hex: '#e8590c' },
    { name: 'yellow', hex: '#d4a017' },
    { name: 'green', hex: '#2f9e44' },
    { name: 'blue', hex: '#1971c2' },
    { name: 'purple', hex: '#9c36b5' },
    { name: 'black', hex: '#000000' },
  ],
};

/**
 * The label color that stays readable on a fill: the theme's dark label color on
 * light fills, white on dark ones. "Dark" is judged by perceived brightness
 * (the YIQ/ITU weights: green looks brighter than red, red brighter than blue),
 * with the cutoff at about half brightness.
 */
export function contrastText(fillHex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(fillHex.slice(i, i + 2), 16));
  const brightness = (299 * r + 587 * g + 114 * b) / 1000;
  return brightness < 128 ? '#ffffff' : theme.node.labelColor;
}

/**
 * A directed edge's arrowhead size, [length, width] in world units. It grows with
 * the line, but gently (with the square root), so a thick line's head doesn't
 * dwarf the drawing: the head's area is proportional to the line width.
 */
export function arrowSize(e) {
  const w = theme.edge.widths[e.width] ?? theme.edge.widths.normal;
  const grow = Math.sqrt(w / theme.edge.widths.normal);
  return [theme.edge.arrow.length * grow, theme.edge.arrow.width * grow];
}
