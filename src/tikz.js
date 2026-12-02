// tikz.js — turns the drawing into a compact TikZ picture: a tikzpicture
// environment inside \scalebox{theme.export.scale} (no comments, no blank lines;
// \scalebox is graphicx's, which nearly every document already loads).
//
//   graphToTikz(graph)  ->  the text, or '' when there is nothing to draw
//
// How the drawing maps onto it:
//
//   * COORDINATES are in cm: theme.export.pxPerCm canvas pixels = 1cm (40: one
//     grid-dot spacing). TikZ's y points up and the canvas's down, so y is flipped; the
//     whole drawing is shifted so the lower-left corner of its invisible box
//     (Graph.componentBounds, which takes in nodes and curves) is (0,0). Numbers
//     are rounded to 2 decimals.
//
//   * ORDER: every edge first, then every node. Edges run between exact
//     coordinates, not node names, and the nodes are drawn afterwards with an opaque
//     fill, so they cover the ends of the edges, exactly as on screen.
//
//   * FILLS (paint-bucket faces) come first, so they sit under everything: each is
//     its face's outline as a closed polygon, `\fill[fill=…,fill opacity=…]`, with
//     holes as extra rings under `even odd rule`. Highlighter ink is never exported.
//   * EDGES are the very curves the editor draws: a straight line is `a--b`, and a
//     curve (a fanned repeat edge, a loop, a line bent by hand) is written with its
//     Bézier control points, `a .. controls c1 and c2 .. b`. (TikZ only has cubic
//     curves; a quadratic one is converted exactly.) A three-point line is the same
//     written piece after piece, one `.. controls .. ..` per piece of its spline.
//     Edges that share the same options are written in ONE \draw.
//
//   * ARROWHEADS of directed edges sit in the MIDDLE of the edge, as in the editor.
//     They are written as the editor's very triangles, `\fill[…] (tip)--(a)--(b)--cycle`,
//     one \fill per color holding all of that color's heads. (TikZ's own arrow tips
//     only go at path ends; putting one mid-path would need a library in the
//     preamble. Plain triangles need nothing, and match the editor exactly.)
//
//   * APPEARANCE: the look most nodes share is defined once as the style `v` in the
//     tikzpicture's options, and the look most edges share as `e`. A node or edge
//     that differs adds only the difference (another size, fill, border or line color,
//     width, dotted/dashed). Colors are written inline as rgb, so nothing needs
//     defining outside the picture.
//
//   * LABELS are `node[midway,sloped,above]{text}`: along the line, beside it (`below`
//     when the editor puts it on the other side). Characters TeX treats specially are escaped.

import { theme, contrastText, arrowSize } from './theme.js';
import { midArrowCorners } from './edgeshape.js';
import { resolveFills } from './faces.js';

const PT_PER_CM = 28.4528; // TeX points in a centimeter
const WRAP = 100; // start a new line in a long \draw after about this many characters

/** Round to `places` decimals, written without trailing zeros (and never "-0"). */
function num(v, places = 2) {
  const f = 10 ** places;
  return String(Math.round(v * f) / f + 0);
}

/** A color for TikZ: a name for pure black/white, else an inline rgb. */
function color(hex) {
  const h = hex.toLowerCase();
  if (h === '#ffffff') return 'white';
  if (h === '#000000') return 'black';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `{rgb,255:red,${r};green,${g};blue,${b}}`;
}

/** Make text safe for TeX. */
function texEscape(text) {
  return [...text]
    .map((ch) => {
      if ('&%$#_{}'.includes(ch)) return `\\${ch}`;
      if (ch === '~') return '\\textasciitilde{}';
      if (ch === '^') return '\\textasciicircum{}';
      if (ch === '\\') return '\\textbackslash{}';
      return ch;
    })
    .join('');
}

/** The value that occurs most often in `items` (by `keyOf`); the earliest wins a tie. */
function mostCommon(items, keyOf) {
  const counts = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!counts.has(k)) counts.set(k, { item: it, n: 0 });
    counts.get(k).n++;
  }
  let best = null;
  for (const c of counts.values()) if (!best || c.n > best.n) best = c;
  return best.item;
}

export function graphToTikz(graph) {
  if (graph.nodes.length === 0) return '';
  const px = theme.export.pxPerCm;

  // The invisible box around everything: its lower-left corner becomes (0,0).
  const boxes = graph.componentBounds();
  const minX = Math.min(...boxes.map((b) => b.minX));
  const maxY = Math.max(...boxes.map((b) => b.maxY));
  const P = (p) => `(${num((p.x - minX) / px)},${num((maxY - p.y) / px)})`;
  const lineWidth = (px_) => `${num((px_ / px) * PT_PER_CM, 1)}pt`;

  // ---- the look most nodes share (style v), and what makes one differ ----
  const nodeKey = (n) => `${n.radius}|${n.fill}|${n.stroke}`;
  const base = mostCommon(graph.nodes, nodeKey);
  // A label's font size follows the circle (radius x labelFontRatio px). TeX's normal
  // 10pt text matches radius 16, so only other sizes need a \fontsize.
  const fontOption = (radius) => {
    const pt = ((radius * theme.node.labelFontRatio) / px) * PT_PER_CM;
    return Math.abs(pt - 10) < 0.2 ? [] : [`font=\\fontsize{${num(pt, 1)}}{${num(pt * 1.2, 1)}}\\selectfont`];
  };
  const sizeOptions = (radius) => [`minimum size=${num((2 * radius) / px)}cm`, ...fontOption(radius)];
  // The editor draws labels white on dark fills; say so, or TeX's black text would
  // vanish. It belongs to the SHARED style when most nodes have a dark fill.
  const whiteText = (fill) => contrastText(fill) === '#ffffff';
  const vStyle = [
    'circle',
    `draw=${color(base.stroke)}`,
    `fill=${color(base.fill)}`,
    ...(whiteText(base.fill) ? ['text=white'] : []),
    ...sizeOptions(base.radius),
    'inner sep=0pt',
    `line width=${lineWidth(theme.node.strokeWidth)}`,
  ].join(',');

  const styles = [`v/.style={${vStyle}}`];

  // ---- face fills (paint bucket), drawn first so they sit under everything ----
  // Each is its face's outline as a polygon (`--` between corners, `--cycle` to
  // close), plus one more closed ring per hole; `even odd rule` leaves the holes
  // unfilled. Corners that round to the same TikZ coordinate are merged. Long
  // outlines are wrapped onto several lines.
  const fillLines = [];
  const resolved = graph.fills.length ? resolveFills(graph) : new Map();
  for (const fill of graph.fills) {
    const face = resolved.get(fill.id);
    if (!face) continue; // a fill whose face no longer exists isn't shown, so isn't exported
    const rings = [face.pts, ...face.holes]
      .map((ring) => {
        const coords = [];
        for (const p of ring) {
          const c = P(p);
          if (c !== coords[coords.length - 1]) coords.push(c);
        }
        if (coords.length > 1 && coords[0] === coords[coords.length - 1]) coords.pop();
        return coords;
      })
      .filter((coords) => coords.length >= 3);
    if (rings.length === 0) continue;
    const opts = [`fill=${color(fill.color)}`];
    if (fill.opacity < 1) opts.push(`fill opacity=${num(fill.opacity)}`);
    if (rings.length > 1) opts.push('even odd rule');
    const tokens = rings.flatMap((coords) => [...coords.map((c, i) => (i === 0 ? c : `--${c}`)), '--cycle']);
    const lines = [`\\fill[${opts.join(',')}]`];
    for (const tok of tokens) {
      const sep = tok.startsWith('--') ? '' : ' ';
      if (lines[lines.length - 1].length + tok.length > 110) lines.push(`  ${tok}`);
      else lines[lines.length - 1] += sep + tok;
    }
    lines[lines.length - 1] += ';';
    fillLines.push(...lines);
  }

  // ---- edges ----
  const edgeLines = [];
  if (graph.edges.length > 0) {
    // The look most edges share (style e) is their color AND thickness; an edge
    // that differs in either adds just the difference.
    const widthOf = (e) => theme.edge.widths[e.width] ?? theme.edge.widths.normal;
    const baseEdge = mostCommon(graph.edges, (e) => `${e.color}|${widthOf(e)}`);
    styles.push(`e/.style={draw=${color(baseEdge.color)},line width=${lineWidth(widthOf(baseEdge))}}`);

    const groups = new Map(); // options text -> [path pieces]
    const arrowHeads = new Map(); // edge color -> [triangles], for the arrowheads after the lines
    for (const e of graph.edges) {
      const opts = ['e'];
      if (e.color !== baseEdge.color) opts.push(`draw=${color(e.color)}`);
      if (widthOf(e) !== widthOf(baseEdge)) opts.push(`line width=${lineWidth(widthOf(e))}`);
      if (e.lineType === 'dotted' || e.lineType === 'dashed') opts.push(e.lineType);

      const shape = graph.edgeShape(e);
      if (e.directed) {
        const corners = midArrowCorners(shape, ...arrowSize(e));
        if (!arrowHeads.has(e.color)) arrowHeads.set(e.color, []);
        arrowHeads.get(e.color).push(`${corners.map(P).join('--')}--cycle`);
      }

      const labelNode = (pos) => {
        const at = graph.edgeLabelPlacement(e, theme.edge.label.offset);
        // On a directed edge the arrowhead sits at the middle too: the label keeps
        // clear of it by half the head's width (`above=…cm` = that much further out).
        const side = at.side > 0 ? 'above' : 'below';
        const clear = e.directed ? `=${num(arrowSize(e)[1] / 2 / theme.export.pxPerCm, 3)}cm` : '';
        return ` node[${pos ? `${pos},` : ''}sloped,${side}${clear}]{${texEscape(e.label)}}`;
      };

      let piece;
      let labelDone = false;
      if (shape.kind === 'line') {
        piece = `${P(shape.p0)}--${P(shape.p1)}`;
      } else if (shape.kind === 'multi') {
        // A chain of cubics, each continuing from the last point. The middle of a
        // three-point line is exactly the end of its SECOND piece (the middle
        // shaping point), so its label is anchored to that coordinate (a node
        // without `pos` sits at the point just reached).
        piece = P(shape.segs[0].p0);
        shape.segs.forEach((g, i) => {
          piece += ` .. controls ${P(g.c1)} and ${P(g.c2)} .. ${P(g.p1)}`;
          if (e.label && i === 1 && shape.segs.length > 2) {
            piece += labelNode('');
            labelDone = true;
          }
        });
      } else {
        let { c1, c2 } = shape;
        if (shape.kind === 'quad') {
          // A quadratic curve as the equivalent cubic: each control point is 2/3 of the way from an end to the quad's.
          c1 = { x: shape.p0.x + ((shape.c.x - shape.p0.x) * 2) / 3, y: shape.p0.y + ((shape.c.y - shape.p0.y) * 2) / 3 };
          c2 = { x: shape.p1.x + ((shape.c.x - shape.p1.x) * 2) / 3, y: shape.p1.y + ((shape.c.y - shape.p1.y) * 2) / 3 };
        }
        piece = `${P(shape.p0)} .. controls ${P(c1)} and ${P(c2)} .. ${P(shape.p1)}`;
      }

      if (e.label && !labelDone) piece += labelNode('midway');

      // Edges with the same options share one \draw.
      const key = opts.join(',');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(piece);
    }

    // One \draw per set of options; long ones continue on further lines.
    for (const [key, pieces] of groups) {
      let line = `\\draw[${key}]`;
      let onLine = 0; // pieces already on this line
      for (const piece of pieces) {
        if (onLine > 0 && line.length + piece.length > WRAP) {
          edgeLines.push(line);
          line = piece;
          onLine = 1;
        } else {
          line += ` ${piece}`;
          onLine++;
        }
      }
      edgeLines.push(`${line};`);
    }

    // Arrowheads, on top of the lines: one \fill per color, wrapped like the \draws.
    for (const [c, tris] of arrowHeads) {
      let line = `\\fill[fill=${color(c)}]`;
      let onLine = 0;
      for (const tri of tris) {
        if (onLine > 0 && line.length + tri.length > WRAP) {
          edgeLines.push(line);
          line = tri;
          onLine = 1;
        } else {
          line += ` ${tri}`;
          onLine++;
        }
      }
      edgeLines.push(`${line};`);
    }
  }

  // ---- nodes ----
  const nodeLines = graph.nodes.map((n) => {
    const opts = ['v'];
    if (n.radius !== base.radius) opts.push(...sizeOptions(n.radius));
    if (n.fill !== base.fill) opts.push(`fill=${color(n.fill)}`);
    if (n.stroke !== base.stroke) opts.push(`draw=${color(n.stroke)}`);
    // Only where the label color differs from the shared style's (see whiteText above).
    if (whiteText(n.fill) !== whiteText(base.fill)) opts.push(whiteText(n.fill) ? 'text=white' : 'text=black');
    return `\\node[${opts.join(',')}] at ${P(n)} {${texEscape(n.label)}};`;
  });

  const picture = [`\\begin{tikzpicture}[${styles.join(',')}]`, ...fillLines, ...edgeLines, ...nodeLines, '\\end{tikzpicture}'].join('\n');
  // Scale the finished picture down to a document-friendly size. \scalebox (from
  // graphicx) shrinks EVERYTHING uniformly — coordinates, circles, text, line
  // widths — so the result looks exactly like the editor, only smaller. (TikZ's own
  // scale= option would shrink only the coordinates and leave full-size nodes.)
  // The % keeps the newline after the brace from becoming a space in the document.
  const scale = theme.export.scale ?? 1;
  if (scale === 1) return picture;
  return `\\scalebox{${num(scale)}}{%\n${picture}}`;
}
