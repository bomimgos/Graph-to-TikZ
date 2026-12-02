// imageread.js — turn a picture of a graph into nodes and edges. Pure pixel work: no
// network, no model, nothing here knows about the editor (importer.js applies the result).
//
//   readGraphImage(imageData)  ->  { nodes, edges, loops, ... }   (all in pixels of that image)
//
// The idea, in the order the code does it:
//
//   1. INK. Call whatever differs from the page's background color "ink" (a pixel's
//      distance from the background, thresholded). That makes black-on-white, white-on-black
//      and colored figures all look the same to everything below.
//
//   2. NODES are circles. A circle is easiest to see from its outline: every point of
//      the outline sits the same distance r from the center, and the ink changes
//      across the outline in the direction of the center. So every outline pixel can
//      "vote" for where the center is, r steps along its own gradient. Votes from a
//      real circle pile up in one spot (the Hough transform). A pile is only a
//      suggestion: each is then checked by walking all the way around the circle (is
//      the rim inked all the way, and clear just outside it, except where lines leave?).
//      Loops, text letters and gaps between lines fail that walk.
//
//   3. EDGES. With the nodes known, an edge between two of them either exists or not,
//      and "exists" means: the curve that would join them is drawn. For every pair we
//      try a straight line and a family of gently bent curves (the same quadratic
//      curves the editor draws, one for each sideways bulge) and ask what fraction of
//      the path is inked. A wrong guess fails within a few samples, so this is cheap.
//      Paths that pass through a third node are refused, as the picture can't tell a
//      long edge from two short ones there.
//
//   4. ARROWS. An arrowhead is a V of extra ink widening away from the node, and nothing
//      else looks like that. If anything else is crowding the end of the line, we do
//      not guess: the edge is left undirected.
//
//   5. LOOPS and 6. LABELS come from the ink left over once nodes and edges are rubbed out
//      (see the second half of this file).
//
// Wherever the picture is ambiguous the reader leaves something out rather than invent it.

import { describeGlyph, loadTemplates, matchGlyph, readLabels } from './glyphs.js';

// ---------------------------------------------------------------------------------------
// 1. Ink
// ---------------------------------------------------------------------------------------

/** Largest side the reader works at; bigger images are shrunk by the caller first. */
export const MAX_SIDE = 1400;

/**
 * Work out which pixels are ink.
 * Returns { W, H, rgb, D, M, Mt, bg, thr }:
 *   D   0..1, how different each pixel is from the background
 *   M   1 where D is above the threshold ("ink")
 *   Mt  M grown by TOL pixels: "ink within a hair of here", used when testing whether a
 *       curve is drawn (centers and curves are only accurate to about a pixel)
 */
export function buildInk(img) {
  const { width: W, height: H, data } = img;
  const n = W * H;
  const rgb = new Uint8Array(n * 3);
  const hist = new Uint32Array(4096);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const a = data[p + 3] / 255;
    const r = Math.round(data[p] * a + 255 * (1 - a));
    const g = Math.round(data[p + 1] * a + 255 * (1 - a));
    const b = Math.round(data[p + 2] * a + 255 * (1 - a));
    rgb[3 * i] = r;
    rgb[3 * i + 1] = g;
    rgb[3 * i + 2] = b;
    hist[((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)]++;
  }
  // The background is the most common color (a figure is mostly page).
  let best = 0;
  for (let k = 1; k < 4096; k++) if (hist[k] > hist[best]) best = k;
  let sr = 0, sg = 0, sb = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    const k = ((rgb[3 * i] >> 4) << 8) | ((rgb[3 * i + 1] >> 4) << 4) | (rgb[3 * i + 2] >> 4);
    if (k === best) {
      sr += rgb[3 * i];
      sg += rgb[3 * i + 1];
      sb += rgb[3 * i + 2];
      cnt++;
    }
  }
  const bg = [sr / cnt, sg / cnt, sb / cnt];
  const D = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dr = Math.abs(rgb[3 * i] - bg[0]);
    const dg = Math.abs(rgb[3 * i + 1] - bg[1]);
    const db = Math.abs(rgb[3 * i + 2] - bg[2]);
    D[i] = Math.max(dr, dg, db) / 255;
  }
  const thr = otsu(D);
  // Thin lines (less than a pixel wide once the picture was shrunk) come out pale, and
  // pale in patches. For "is a line drawn here?" a weaker cut is used than for shapes.
  const weakThr = Math.max(0.12, 0.45 * thr);
  const M = new Uint8Array(n);
  const Mw = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    M[i] = D[i] >= thr ? 1 : 0;
    Mw[i] = D[i] >= weakThr ? 1 : 0;
  }
  const Mt = dilate(Mw, W, H, TOL);
  const { Gx, Gy } = gradients(D, W, H);
  // A picture drawn without anti-aliasing has almost no in-between grays along its edges
  // (the ink is either there or not). Its circles are staircases, which need smoothing
  // before their slopes can be trusted; a normal picture is better left sharp.
  let inkPixels = 0;
  let midPixels = 0;
  for (let i = 0; i < n; i++) {
    if (D[i] > 0.1) {
      inkPixels++;
      if (D[i] < 0.8) midPixels++;
    }
  }
  const hardEdged = inkPixels > 0 && midPixels / inkPixels < 0.12;
  const { Gx: Hx, Gy: Hy } = hardEdged ? gradients(D, W, H, true) : { Gx, Gy };
  return { W, H, rgb, D, M, Mw, Mt, Gx, Gy, Hx, Hy, hardEdged, bg, thr, weakThr, wG: typicalLineWidth(Mw, W, H) };
}

/** The slope of the ink (how fast D changes going right, and going down) at every pixel. */
function gradients(D0, W, H, smooth = false) {
  // With `smooth`, blur first (a [1 2 1] blur each way): on a picture drawn without
  // anti-aliasing the edges are staircases, whose slope jumps about at every step;
  // smoothed, it is steady. (Used to find circles; line directions use the sharp one.)
  if (!smooth) return slopes(D0, W, H);
  const D = new Float32Array(W * H);
  const tmp = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      tmp[i] = (D0[x > 0 ? i - 1 : i] + 2 * D0[i] + D0[x < W - 1 ? i + 1 : i]) / 4;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      D[i] = (tmp[y > 0 ? i - W : i] + 2 * tmp[i] + tmp[y < H - 1 ? i + W : i]) / 4;
    }
  }
  return slopes(D, W, H);
}

function slopes(D, W, H) {
  const Gx = new Float32Array(W * H);
  const Gy = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      Gx[i] = (D[i - W + 1] + 2 * D[i + 1] + D[i + W + 1] - D[i - W - 1] - 2 * D[i - 1] - D[i + W - 1]) / 8;
      Gy[i] = (D[i + W - 1] + 2 * D[i + W] + D[i + W + 1] - D[i - W - 1] - 2 * D[i - W] - D[i - W + 1]) / 8;
    }
  }
  return { Gx, Gy };
}

/**
 * Which way does the line through (x, y) run? Looks at the slope of the ink in a small
 * window: along a single line the slope points straight across it. Returns the line's
 * direction in radians (modulo pi), or null where there is no single clear line (a
 * crossing, a blob, bare page).
 */
function lineDirectionAt(F, x, y) {
  const cx = Math.round(x);
  const cy = Math.round(y);
  if (cx < 3 || cy < 3 || cx >= F.W - 3 || cy >= F.H - 3) return null;
  let jxx = 0;
  let jyy = 0;
  let jxy = 0;
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      const i = (cy + dy) * F.W + cx + dx;
      const gx = F.Gx[i];
      const gy = F.Gy[i];
      jxx += gx * gx;
      jyy += gy * gy;
      jxy += gx * gy;
    }
  }
  const energy = jxx + jyy;
  if (energy < 0.05) return null;
  const spread = Math.hypot(jxx - jyy, 2 * jxy);
  if (spread / energy < 0.7) return null;
  return 0.5 * Math.atan2(2 * jxy, jxx - jyy) + Math.PI / 2;
}

/**
 * How thick the lines are, typically: the median length of the short horizontal and
 * vertical runs of ink (a line crossing a row at an angle makes a run a little longer
 * than its thickness, which is fine here).
 */
function typicalLineWidth(Mw, W, H) {
  const counts = new Uint32Array(14);
  const tally = (len) => {
    if (len > 0 && len < counts.length) counts[len]++;
  };
  for (let y = 0; y < H; y++) {
    let run = 0;
    for (let x = 0; x <= W; x++) {
      if (x < W && Mw[y * W + x]) run++;
      else {
        tally(run);
        run = 0;
      }
    }
  }
  for (let x = 0; x < W; x++) {
    let run = 0;
    for (let y = 0; y <= H; y++) {
      if (y < H && Mw[y * W + x]) run++;
      else {
        tally(run);
        run = 0;
      }
    }
  }
  let total = 0;
  for (let k = 1; k < counts.length; k++) total += counts[k];
  let acc = 0;
  for (let k = 1; k < counts.length; k++) {
    acc += counts[k];
    if (acc >= total / 2) return Math.max(1, k);
  }
  return 2;
}

/** How far (pixels) a drawn curve may stray from the curve we are testing. */
const TOL = 2;

/** Otsu's method on the "different from background" values: the cut that best splits ink from page. */
function otsu(D) {
  const BINS = 64;
  const h = new Float64Array(BINS);
  let total = 0;
  for (let i = 0; i < D.length; i++) {
    if (D[i] > 0.08) {
      h[Math.min(BINS - 1, (D[i] * BINS) | 0)]++;
      total++;
    }
  }
  if (total === 0) return 0.5;
  let sumAll = 0;
  for (let b = 0; b < BINS; b++) sumAll += b * h[b];
  let wB = 0, sumB = 0, bestVar = -1, bestBin = 0;
  for (let b = 0; b < BINS; b++) {
    wB += h[b];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += b * h[b];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > bestVar) {
      bestVar = v;
      bestBin = b;
    }
  }
  return Math.max(0.25, Math.min(0.6, (bestBin + 1) / BINS));
}

/** Grow a 0/1 mask by `rad` pixels in every direction (square neighborhood, done as two passes). */
export function dilate(mask, W, H, rad) {
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = 0;
      for (let k = Math.max(0, x - rad); k <= Math.min(W - 1, x + rad) && !v; k++) v = mask[y * W + k];
      tmp[y * W + x] = v;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let v = 0;
      for (let k = Math.max(0, y - rad); k <= Math.min(H - 1, y + rad) && !v; k++) v = tmp[k * W + x];
      out[y * W + x] = v;
    }
  }
  return out;
}

const at = (F, mask, x, y) => {
  const ix = Math.round(x);
  const iy = Math.round(y);
  return ix >= 0 && iy >= 0 && ix < F.W && iy < F.H ? mask[iy * F.W + ix] : 0;
};

// ---------------------------------------------------------------------------------------
// 2. Nodes
// ---------------------------------------------------------------------------------------

/**
 * Walk once around the circle (cx, cy, r) and report how well it is a node's rim:
 *   rim    fraction of the walk with ink just inside the edge
 *   clear  fraction with bare page just outside it (edges leaving a node use some of this up)
 */
function rimStats(F, cx, cy, r) {
  const N = Math.max(24, Math.ceil((2 * Math.PI * r) / 1.5));
  let rim = 0;
  let clear = 0;
  for (let k = 0; k < N; k++) {
    const a = (2 * Math.PI * k) / N;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    if (
      at(F, F.Mt, cx + ux * (r - 0.6), cy + uy * (r - 0.6)) ||
      at(F, F.Mt, cx + ux * (r - 1.5), cy + uy * (r - 1.5)) ||
      at(F, F.Mt, cx + ux * (r - 2.4), cy + uy * (r - 2.4))
    ) {
      rim++;
    }
    if (!at(F, F.M, cx + ux * (r + 1.8), cy + uy * (r + 1.8)) && !at(F, F.M, cx + ux * (r + 2.8), cy + uy * (r + 2.8))) clear++;
  }
  return { rim: rim / N, clear: clear / N };
}

/** Pixels where the ink changes sharply, with the unit direction (toward more ink) at each. */
function gradientPixels(F) {
  const { W, H } = F;
  const Gx = F.Hx;
  const Gy = F.Hy;
  const ex = [];
  const ey = [];
  const enx = [];
  const eny = [];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx = Gx[i];
      const gy = Gy[i];
      const m = Math.hypot(gx, gy);
      if (m >= 0.12) {
        ex.push(x);
        ey.push(y);
        enx.push(gx / m);
        eny.push(gy / m);
      }
    }
  }
  return { n: ex.length, ex: Float32Array.from(ex), ey: Float32Array.from(ey), enx: Float32Array.from(enx), eny: Float32Array.from(eny) };
}

/**
 * Suggest circles: for each radius, every edge pixel votes for the point r pixels away
 * in the direction of more ink (for the outer rim of a node, that is toward its center).
 */
function houghCandidates(F, rMin, rMax) {
  const { W, H } = F;
  const g = gradientPixels(F);
  const acc = new Uint16Array(W * H);
  const touched = new Int32Array(g.n + 1);
  const out = [];
  for (let r = rMin; r <= rMax; r++) {
    let nt = 0;
    for (let k = 0; k < g.n; k++) {
      const x = Math.round(g.ex[k] + r * g.enx[k]);
      const y = Math.round(g.ey[k] + r * g.eny[k]);
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const idx = y * W + x;
      if (acc[idx] === 0) touched[nt++] = idx;
      acc[idx]++;
    }
    // Votes from a real circle land close together but not on one pixel; the bigger the
    // circle (and the blurrier the picture) the more they spread, so the window grows with r.
    const k = Math.max(1, Math.round(r / 18));
    const need = Math.max(8, 0.27 * 4 * Math.PI * r);
    for (let t = 0; t < nt; t++) {
      const idx = touched[t];
      const x = idx % W;
      const y = (idx / W) | 0;
      if (x < k || y < k || x >= W - k || y >= H - k) continue;
      let s = 0;
      for (let dy = -k; dy <= k; dy++) {
        const row = idx + dy * W;
        for (let dx = -k; dx <= k; dx++) s += acc[row + dx];
      }
      if (s >= need) out.push({ x, y, r, s: s / (4 * Math.PI * r) });
    }
    for (let t = 0; t < nt; t++) acc[touched[t]] = 0;
  }
  out.sort((a, b) => b.s - a.s);
  return out.slice(0, 1500);
}

/**
 * Pin a circle down to a fraction of a pixel. Takes the edge pixels lying on the circle's
 * OUTER rim (where the ink changes sharply, with the slope pointing in toward the
 * middle) and fits the circle that passes closest to all of them. Lines leaving the
 * node and letters inside it don't take part: they are not on that rim.
 */
function refineCircle(F, c0) {
  let cx = c0.x;
  let cy = c0.y;
  let r = c0.r;
  for (let pass = 0; pass < 3; pass++) {
    const x0 = Math.max(1, Math.floor(cx - r - 4));
    const x1 = Math.min(F.W - 2, Math.ceil(cx + r + 4));
    const y0 = Math.max(1, Math.floor(cy - r - 4));
    const y1 = Math.min(F.H - 2, Math.ceil(cy + r + 4));
    const pts = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.hypot(dx, dy);
        if (Math.abs(d - r) > 2.5 || d === 0) continue;
        const i = y * F.W + x;
        const gx = F.Hx[i];
        const gy = F.Hy[i];
        const m = Math.hypot(gx, gy);
        if (m < 0.12) continue;
        // slope must point inward (toward the ink of the rim, which lies inside this edge)
        if ((-gx * dx - gy * dy) / (m * d) < 0.85) continue;
        pts.push({ x, y, w: m });
      }
    }
    if (pts.length < 8) break;
    // Weighted algebraic fit of  x^2 + y^2 = A x + B y + C  (centered first, for accuracy).
    let sw = 0, mx = 0, my = 0;
    for (const p of pts) {
      sw += p.w;
      mx += p.w * p.x;
      my += p.w * p.y;
    }
    mx /= sw;
    my /= sw;
    let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
    for (const p of pts) {
      const u = p.x - mx;
      const v = p.y - my;
      suu += p.w * u * u;
      suv += p.w * u * v;
      svv += p.w * v * v;
      suuu += p.w * u * u * u;
      svvv += p.w * v * v * v;
      suvv += p.w * u * v * v;
      svuu += p.w * v * u * u;
    }
    const det = suu * svv - suv * suv;
    if (Math.abs(det) < 1e-9) break;
    const b1 = 0.5 * (suuu + suvv);
    const b2 = 0.5 * (svvv + svuu);
    const uc = (b1 * svv - b2 * suv) / det;
    const vc = (b2 * suu - b1 * suv) / det;
    const nr = Math.sqrt(uc * uc + vc * vc + (suu + svv) / sw);
    if (!Number.isFinite(nr) || Math.hypot(mx + uc - cx, my + vc - cy) > 4 || Math.abs(nr - r) > 3) break;
    cx = mx + uc;
    cy = my + vc;
    r = nr;
  }
  return { x: cx, y: cy, r };
}

/**
 * Find the nodes. Returns [{ x, y, r }] sorted top to bottom, then left to right.
 * r is the outer radius of the ink.
 */
export function findNodes(F, debug) {
  const rMin = 4;
  const rMax = Math.max(rMin + 1, Math.min(110, Math.floor(Math.min(F.W, F.H) / 3)));
  const cands = houghCandidates(F, rMin, rMax);
  if (debug) debug.cands = cands.length;

  // Check each suggestion by walking the rim, nudging center and radius a little first.
  const verified = [];
  const seen = new Set();
  for (const c of cands) {
    const key = `${Math.round(c.x / 2)},${Math.round(c.y / 2)},${Math.round(c.r / 2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Pin the circle down, then nudge it a little each way and keep whatever scores best.
    const fit = refineCircle(F, c);
    let best = null;
    for (let dr = -0.75; dr <= 0.75; dr += 0.5) {
      for (let dy = -0.5; dy <= 0.5; dy += 0.5) {
        for (let dx = -0.5; dx <= 0.5; dx += 0.5) {
          const r = fit.r + dr + 0.4; // the fitted edge sits mid-way through the rim's soft edge
          if (r < 3) continue;
          const st = rimStats(F, fit.x + dx, fit.y + dy, r);
          const score = st.rim + st.clear - 0.02 * (Math.abs(dx) + Math.abs(dy) + Math.abs(dr));
          if (!best || score > best.score) best = { x: fit.x + dx, y: fit.y + dy, r, score, rim: st.rim, clear: st.clear };
        }
      }
    }
    if (best && best.rim >= 0.9 && best.clear >= 0.35) verified.push(best);
  }

  if (debug) debug.verified = verified.map((v) => ({ ...v }));
  // The same circle is usually suggested several times a pixel apart: keep the best of each.
  verified.sort((a, b) => b.score - a.score || b.r - a.r);
  const distinct = [];
  for (const c of verified) {
    const dup = distinct.some((k) => Math.hypot(k.x - c.x, k.y - c.y) < 0.3 * Math.min(k.r, c.r) + 1 && Math.abs(k.r - c.r) < 0.25 * Math.max(k.r, c.r) + 1);
    if (!dup) distinct.push(c);
  }
  if (debug) debug.distinct = distinct.map((v) => ({ ...v }));
  if (debug) debug.rmax = rMax;
  if (distinct.length === 0) return [];

  // The nodes of one figure are (nearly) the same size. Letters and other decorations
  // are much smaller, and a lone big circle is more likely a decoration than a node. So
  // group the radii, and take the group that matters most: the most circles times their
  // size, among groups of at least two.
  const sorted = distinct.map((k) => k.r).sort((a, b) => a - b);
  const clusters = [];
  for (const r of sorted) {
    // compared with the SMALLEST of the group, so a ladder of sizes can't chain into one group
    const last = clusters[clusters.length - 1];
    if (last && r <= last.min * 1.25) last.members.push(r);
    else clusters.push({ members: [r], min: r });
  }
  let chosen = null;
  const weight = (c) => c.members.length * (c.members.reduce((a, b) => a + b, 0) / c.members.length);
  for (const c of clusters) {
    if (c.members.length >= 2 && (!chosen || weight(c) > weight(chosen))) chosen = c;
  }
  if (!chosen) chosen = clusters[clusters.length - 1];
  const rStar = chosen.members.reduce((a, b) => a + b, 0) / chosen.members.length;

  // Keep the circles of that size, best first, dropping any that overlaps one already kept.
  const kept = [];
  for (const c of distinct) {
    if (c.r < 0.7 * rStar || c.r > 1.45 * rStar) continue;
    if (kept.some((k) => Math.hypot(k.x - c.x, k.y - c.y) < k.r + c.r - 3)) continue;
    kept.push(c);
  }
  if (debug) debug.kept = kept.map((v) => ({ ...v }));
  const nodes = kept.map((k) => ({ x: k.x, y: k.y, r: k.r }));
  nodes.sort((a, b) => Math.round(a.y) - Math.round(b.y) || a.x - b.x);
  return nodes;
}

// ---------------------------------------------------------------------------------------
// 3. Edges
// ---------------------------------------------------------------------------------------

// A curve between nodes A and B is the editor's own: a quadratic whose middle sits `h`
// pixels to the side of the chord (h = 0 is a straight line). Its control point is
// twice as far out as the middle, because a quadratic's middle is only half way to it.

function quadAt(A, C, B, t) {
  const u = 1 - t;
  return { x: u * u * A.x + 2 * u * t * C.x + t * t * B.x, y: u * u * A.y + 2 * u * t * C.y + t * t * B.y };
}

function quadTangent(A, C, B, t) {
  const dx = 2 * (1 - t) * (C.x - A.x) + 2 * t * (B.x - C.x);
  const dy = 2 * (1 - t) * (C.y - A.y) + 2 * t * (B.y - C.y);
  const l = Math.hypot(dx, dy) || 1;
  return { x: dx / l, y: dy / l };
}

/** The pair's frame: chord length, unit sideways direction, midpoint. */
function pairFrame(A, B) {
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const c = Math.hypot(dx, dy);
  return { c, nx: -dy / c, ny: dx / c, mx: (A.x + B.x) / 2, my: (A.y + B.y) / 2 };
}

const controlFor = (f, h) => ({ x: f.mx + f.nx * 2 * h, y: f.my + f.ny * 2 * h });

/**
 * How much of the curve A–B (bulge h) is drawn? Samples every pixel or so, skipping the
 * parts inside the two end nodes. Returns null if the curve runs through some other
 * node (the picture can't tell that from two shorter edges), otherwise
 *   { cover, valid, gaps: [{from, to, x, y}] }  (gaps are runs of un-inked samples)
 * `quick` first tries a few samples and gives up early when it is clearly not drawn.
 */
function curveCover(F, A, B, f, h, near, quickMin) {
  const C = controlFor(f, h);
  const len = Math.max(f.c, f.c * Math.sqrt(1 + (16 * h * h) / (3 * f.c * f.c))); // quadratic arc length, roughly

  // A curve that runs through or skims another node is refused: along its rim the ink
  // is there anyway, so it would "join" two nodes just by passing through a third.
  const insideOther = (p) => {
    for (const k of near) if ((p.x - k.x) * (p.x - k.x) + (p.y - k.y) * (p.y - k.y) < (k.r + 3) * (k.r + 3)) return true;
    return false;
  };

  // Quick test: 14 spread-out samples.
  let valid = 0;
  let ink = 0;
  for (let s = 0; s < 14; s++) {
    const p = quadAt(A, C, B, (s + 0.5) / 14);
    if (insideOther(p)) return null;
    if (Math.hypot(p.x - A.x, p.y - A.y) < A.r + 2 || Math.hypot(p.x - B.x, p.y - B.y) < B.r + 2) continue;
    valid++;
    if (at(F, F.Mt, p.x, p.y)) ink++;
  }
  if (valid < 3) return { cover: 0, valid, gaps: [] };
  if (ink < valid * quickMin) return { cover: ink / valid, valid, gaps: [], quick: true };

  // Full test, about one sample per pixel. Also count the "clean" samples: ink on the
  // curve and bare page a few pixels to both sides of it, as on a real line. A curve
  // that only hits ink by lying across other lines is never clean.
  const N = Math.max(16, Math.ceil(len));
  const side = F.wG / 2 + 3;
  const bent = Math.abs(h) > 2.5;
  valid = 0;
  ink = 0;
  let clean = 0;
  let aligned = 0;
  let misaligned = 0;
  const gaps = [];
  let open = null;
  for (let s = 0; s < N; s++) {
    const t = (s + 0.5) / N;
    const p = quadAt(A, C, B, t);
    if (insideOther(p)) return null;
    if (Math.hypot(p.x - A.x, p.y - A.y) < A.r + 2 || Math.hypot(p.x - B.x, p.y - B.y) < B.r + 2) continue;
    valid++;
    if (at(F, F.Mt, p.x, p.y)) {
      ink++;
      const tg = quadTangent(A, C, B, t);
      if (!at(F, F.Mw, p.x - tg.y * side, p.y + tg.x * side) && !at(F, F.Mw, p.x + tg.y * side, p.y - tg.x * side)) clean++;
      if (bent) {
        // Does the ink here run the same way as the curve? (Two straight edges meeting at
        // a crossing can be hugged by a gentle curve, but they run at an angle to it.)
        const dir = lineDirectionAt(F, p.x, p.y);
        if (dir !== null) {
          let d = Math.abs(dir - Math.atan2(tg.y, tg.x)) % Math.PI;
          d = Math.min(d, Math.PI - d);
          if (d <= (10 * Math.PI) / 180) aligned++;
          else misaligned++;
        }
      }
      if (open) {
        gaps.push(open);
        open = null;
      }
    } else if (!open) open = { from: valid, to: valid, x: p.x, y: p.y, sx: p.x, sy: p.y, n: 1 };
    else {
      open.to = valid;
      open.n++;
      open.sx += p.x;
      open.sy += p.y;
    }
  }
  if (open) gaps.push(open);
  for (const g of gaps) {
    g.x = g.sx / g.n;
    g.y = g.sy / g.n;
  }
  return { cover: valid ? ink / valid : 0, clean: valid ? clean / valid : 0, aligned, misaligned, valid, gaps };
}

/**
 * All edges between the nodes. `strict` coverage means "drawn without a break"; edges
 * with a break are found later, by findInterruptedEdges, once label text is known.
 * Returns [{ a, b, h, apex, cover }] with a < b (indexes into `nodes`).
 */
export function findEdges(F, nodes, { minCover = 0.94 } = {}) {
  const edges = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      for (const e of edgesBetween(F, nodes, i, j, { minCover, quickMin: 0.8 })) edges.push(e);
    }
  }
  return edges;
}

/** Edges between node i and node j: one per distinct curve that is drawn. */
function edgesBetween(F, nodes, i, j, { minCover, quickMin, accept }) {
  const A = nodes[i];
  const B = nodes[j];
  const f = pairFrame(A, B);
  if (f.c < A.r + B.r + 4) return [];
  const reach = f.c * 0.7 + 2;
  const near = nodes.filter((k, idx) => idx !== i && idx !== j && Math.hypot(k.x - f.mx, k.y - f.my) < reach + k.r);

  const hMax = Math.max(2, 0.42 * f.c);
  const step = 1;
  const good = [];
  for (let h = -hMax; h <= hMax; h += step) {
    const res = curveCover(F, A, B, f, h, near, quickMin);
    if (!res || res.quick) continue;
    // A bend needs real evidence: enough of the curve in the clear between the two nodes
    // (when the nodes nearly touch, two straight edges meeting at a crossing can pass for
    // a curve), and mostly bare page beside it.
    const bent = Math.abs(h) > 2.5;
    const enough = !bent || (res.valid >= 40 && res.valid >= 2.2 * Math.max(A.r, B.r));
    const judged = res.aligned + res.misaligned;
    const smooth = !bent || (judged >= 6 && res.aligned >= 0.75 * judged);
    const ok = enough && smooth && (accept ? accept(res, f, h) : res.cover >= minCover && (!bent || res.clean >= 0.55));
    if (ok) good.push({ h, cover: res.cover, res });
  }
  // Neighboring bulges all trace (nearly) the same line: keep the best of each run.
  const out = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const top = Math.max(...run.map((r) => r.cover));
    const tied = run.filter((r) => r.cover >= top - 0.01);
    const h = tied.reduce((s, r) => s + r.h, 0) / tied.length;
    out.push({ a: i, b: j, h, apex: { x: f.mx + f.nx * h, y: f.my + f.ny * h }, cover: top, gaps: tied[0].res.gaps });
    run = [];
  };
  for (const g of good) {
    if (run.length && g.h - run[run.length - 1].h > step * 2.5) flush();
    run.push(g);
  }
  flush();
  // Two lines closer than a few pixels are one line drawn blurry (a lone thin line can
  // fit two slightly different bends): keep the better fitting of the two.
  const MIN_SEPARATION = 5;
  for (let k = 1; k < out.length; ) {
    if (Math.abs(out[k].h - out[k - 1].h) < MIN_SEPARATION) {
      const keep = out[k].cover > out[k - 1].cover + 1e-9 || (Math.abs(out[k].cover - out[k - 1].cover) <= 1e-9 && Math.abs(out[k].h) < Math.abs(out[k - 1].h)) ? k : k - 1;
      out.splice(keep === k ? k - 1 : k, 1);
    } else k++;
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// 4. Arrowheads
// ---------------------------------------------------------------------------------------

/** Points along an edge from one end: [{x, y, tx, ty}] one pixel apart, starting `from` pixels out of node X's rim. */
function walkFromEnd(nodes, e, endIsB, from, to) {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const f = pairFrame(A, B);
  const C = controlFor(f, e.h);
  const X = endIsB ? B : A;
  // March along the curve with small steps, measuring distance traveled.
  const pts = [];
  let t = endIsB ? 1 : 0;
  const dir = endIsB ? -1 : 1;
  let prev = quadAt(A, C, B, t);
  let travelled = 0;
  // first get out of the node: rim radius + `from`
  while (t >= 0 && t <= 1 && Math.hypot(prev.x - X.x, prev.y - X.y) < X.r + from) {
    t += dir * 0.002;
    prev = quadAt(A, C, B, t);
  }
  let sNext = 0;
  while (t >= 0 && t <= 1 && travelled <= to - from) {
    const p = quadAt(A, C, B, t);
    travelled += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
    if (travelled >= sNext) {
      const tg = quadTangent(A, C, B, t);
      // tangent pointing AWAY from the node
      pts.push({ x: p.x, y: p.y, tx: dir === -1 ? -tg.x : tg.x, ty: dir === -1 ? -tg.y : tg.y, s: travelled });
      sNext += 1;
    }
    t += dir * 0.002;
  }
  return pts;
}

/** Typical thickness (pixels) of the line along the middle of an edge. */
function lineWidth(F, nodes, e) {
  const A = nodes[e.a];
  const B = nodes[e.b];
  const f = pairFrame(A, B);
  const C = controlFor(f, e.h);
  const ws = [];
  for (let s = 0; s < 9; s++) {
    const t = 0.3 + (0.4 * s) / 8;
    const p = quadAt(A, C, B, t);
    const tg = quadTangent(A, C, B, t);
    const nx = -tg.y;
    const ny = tg.x;
    let w = 0;
    for (let d = -6; d <= 6; d += 0.5) {
      const x = Math.round(p.x + nx * d);
      const y = Math.round(p.y + ny * d);
      if (x >= 0 && y >= 0 && x < F.W && y < F.H) w += F.D[y * F.W + x] * 0.5;
    }
    ws.push(w);
  }
  ws.sort((a, b) => a - b);
  return Math.max(1, ws[ws.length >> 1]);
}

/**
 * Is there an arrowhead at node X's end of this edge? Returns { state: 'yes' | 'no' | 'unsure', ... }.
 *
 * A (filled) arrowhead is a solid triangle that starts at the line's tip and widens
 * away from the node, so beside the line, close to the node, there is ink touching
 * the line on BOTH sides, getting wider the farther out you go. We measure that: at
 * each step along the last stretch of the edge, how far does ink reach out from the
 * line on each side without a break? Three things this must not mistake for a head:
 *   - a neighboring line leaving the same node (also touches the line, but is widest
 *     right at the node, and usually only on one side),
 *   - text beside the line (not touching it),
 *   - a crossing line (extends far beyond where a head could reach).
 * Anything that makes the answer doubtful comes back 'unsure', and the edge stays undirected.
 */
function arrowAt(F, nodes, e, endIsB, w0) {
  const X = nodes[endIsB ? e.b : e.a];
  const S = Math.min(28, 8 * w0 + 8);
  const cap = Math.max(7, Math.min(16, X.r * 0.9 + 2));
  const pts = walkFromEnd(nodes, e, endIsB, 1.0, S);
  if (pts.length < 6) return { state: 'unsure', inLeft: 0, inRight: 0, out: 0, arrowLike: true };
  const insideNode = (x, y) => nodes.some((k) => (x - k.x) * (x - k.x) + (y - k.y) * (y - k.y) < (k.r + 1.2) * (k.r + 1.2));
  const wing = [[], []]; // per side, per step: how far ink reaches out from the line, unbroken
  let out = 0;
  for (const p of pts) {
    const nx = -p.ty;
    const ny = p.tx;
    const reach = 0.7 * p.s + 3 + w0 / 2; // a head cannot be wider than this at this distance
    for (let side = 0; side < 2; side++) {
      const sg = side === 0 ? -1 : 1;
      let run = 0;
      let broken = false;
      for (let d = w0 / 2 + 0.5; d <= cap; d += 0.5) {
        const x = p.x + nx * d * sg;
        const y = p.y + ny * d * sg;
        const inkW = !insideNode(x, y) && at(F, F.Mw, x, y);
        if (!broken) {
          if (inkW) run = d - w0 / 2;
          else if (d > w0 / 2 + 1.4) broken = true; // allow the line's own soft edge
        } else if (d > reach && !insideNode(x, y) && at(F, F.M, x, y)) {
          out++; // solid ink where no head could be: something else is here
        }
      }
      if (run > reach) out += 3;
      wing[side].push(Math.max(0, run - 0.5));
    }
  }
  // Find the stretch of steps where ink really hugs the line (a few quiet steps may
  // interrupt it, but two in a row end it), and keep the biggest such stretch.
  const summarize = (w) => {
    let best = { area: 0, start: 0, end: 0, peak: 0, centroid: 0, density: 0, length: 0 };
    let i = 0;
    while (i < w.length) {
      if (w[i] < 0.5) {
        i++;
        continue;
      }
      let j = i;
      let end = i;
      while (j < w.length && !(w[j] < 0.5 && (j + 1 >= w.length || w[j + 1] < 0.5))) {
        if (w[j] >= 0.5) end = j;
        j++;
      }
      let area = 0;
      let moment = 0;
      let peak = 0;
      let filled = 0;
      for (let k = i; k <= end; k++) {
        area += w[k];
        moment += w[k] * (k - i);
        peak = Math.max(peak, w[k]);
        if (w[k] >= 0.5) filled++;
      }
      if (area > best.area) {
        const length = end - i + 1;
        best = { area, start: i, end, peak, length, density: filled / length, centroid: area ? moment / area / Math.max(1, length - 1) : 0 };
      }
      i = j + 1;
    }
    return best;
  };
  const L = summarize(wing[0]);
  const R = summarize(wing[1]);
  // a head begins right at the node (its tip touches the rim), so its ink starts within a few steps of it
  const headLike = (m) => m.area >= 4 && m.peak >= 1.4 && m.length >= 3 && m.density >= 0.6 && m.centroid >= 0.45 && m.start <= 7;
  // a head's two sides are mirror images: they start together, and end together (its base is square to the line)
  const together = Math.abs(L.start - R.start) <= 2 && Math.abs(L.end - R.end) <= 1 && Math.max(L.area, R.area) <= 2 * Math.min(L.area, R.area);
  const arrowLike = L.area >= 2 && R.area >= 2 && L.area + R.area >= 6;
  let state = 'unsure';
  if (out >= 3) state = 'unsure';
  else if (headLike(L) && headLike(R) && together && L.area + R.area >= 8) state = 'yes';
  else if (!arrowLike) state = 'no';
  return { state, inLeft: Math.round(L.area), inRight: Math.round(R.area), out, arrowLike, wingL: wing[0].map((v) => +v.toFixed(1)), wingR: wing[1].map((v) => +v.toFixed(1)) };
}

/** Fill in `directed` on every edge: 'ab' (arrow at B), 'ba' (arrow at A) or null. */
export function findDirections(F, nodes, edges) {
  for (const e of edges) {
    const w0 = lineWidth(F, nodes, e);
    e.width = w0;
    const atA = arrowAt(F, nodes, e, false, w0);
    const atB = arrowAt(F, nodes, e, true, w0);
    e.arrows = [atA.state, atB.state];
    e.arrowInfo = [atA, atB];
    // One end is clearly an arrow and the other end shows nothing like one.
    if (atB.state === 'yes' && !atA.arrowLike) e.directed = 'ab';
    else if (atA.state === 'yes' && !atB.arrowLike) e.directed = 'ba';
    else e.directed = null;
  }
}

// ---------------------------------------------------------------------------------------
// Text inside nodes
// ---------------------------------------------------------------------------------------

/**
 * Cut the glyphs out of the inside of a node: [{ vec, aspect, w, h }] left to right
 * (see glyphs.js), [] if the node has no text, or null if there is text but it is not
 * something we should try to read (too many pieces, or too small).
 *
 * Inside a node the text is "whatever differs from the node's own fill", not from the
 * page: black on white, white on a dark disc, and so on all work the same way.
 */
export function nodeGlyphs(F, node) {
  const { W, H, rgb } = F;
  const r = node.r;
  // The fill: the most common color in the middle of the node.
  const hist = new Map();
  const inner = 0.8 * r;
  for (let y = Math.max(0, Math.floor(node.y - inner)); y <= Math.min(H - 1, Math.ceil(node.y + inner)); y++) {
    for (let x = Math.max(0, Math.floor(node.x - inner)); x <= Math.min(W - 1, Math.ceil(node.x + inner)); x++) {
      if ((x - node.x) * (x - node.x) + (y - node.y) * (y - node.y) > inner * inner) continue;
      const i = 3 * (y * W + x);
      const key = ((rgb[i] >> 3) << 10) | ((rgb[i + 1] >> 3) << 5) | (rgb[i + 2] >> 3);
      hist.set(key, (hist.get(key) ?? 0) + 1);
    }
  }
  let fillKey = 0;
  let top = -1;
  for (const [k, v] of hist) if (v > top) (top = v), (fillKey = k);
  const fill = [((fillKey >> 10) << 3) + 4, (((fillKey >> 5) & 31) << 3) + 4, ((fillKey & 31) << 3) + 4];
  const dist = (x, y) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= W || iy >= H) return 0;
    const i = 3 * (iy * W + ix);
    return Math.max(Math.abs(rgb[i] - fill[0]), Math.abs(rgb[i + 1] - fill[1]), Math.abs(rgb[i + 2] - fill[2])) / 255;
  };

  // How thick is the node's outline? Walk in from the rim along several rays until the
  // color is the fill again.
  const thick = [];
  for (let k = 0; k < 24; k++) {
    const a = (2 * Math.PI * k) / 24;
    const ux = Math.cos(a);
    const uy = Math.sin(a);
    let rho = r - 0.5;
    while (rho > 0.4 * r && dist(node.x + ux * rho, node.y + uy * rho) >= 0.2) rho -= 0.5;
    thick.push(r - rho);
  }
  thick.sort((a, b) => a - b);
  const rim = Math.min(0.3 * r, thick[thick.length >> 1]);
  const rin = Math.min(r - rim - 1.2, 0.82 * r);
  if (rin < 4) return null;

  // Soft ink map inside the disc, scaled so the strongest ink is 1.
  const x0 = Math.floor(node.x - rin);
  const y0 = Math.floor(node.y - rin);
  const w = Math.ceil(2 * rin) + 2;
  const h = w;
  const raw = new Float32Array(w * h);
  let contrast = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const px = x0 + x;
      const py = y0 + y;
      if ((px - node.x) * (px - node.x) + (py - node.y) * (py - node.y) > rin * rin) continue;
      const d = dist(px, py);
      raw[y * w + x] = d;
      if (d > contrast) contrast = d;
    }
  }
  if (contrast < 0.3) return []; // nothing written inside
  const soft = raw.map((v) => Math.min(1, v / contrast));
  return glyphsFromRaster(soft, w, h);
}

/**
 * Split a raster of soft ink values (0..1) into separate characters, left to right.
 * Returns glyph descriptions for glyphs.js, [] when there is no ink, or null when it
 * should not be read (more than three pieces, or letters only a few pixels tall).
 */
export function glyphsFromRaster(soft, w, h) {
  // Hysteresis: a piece starts from solid ink (>= SEED) and grows over every touching
  // pixel that is at least GROW. Thin strokes (the bar of a 4, the foot of a 1) are
  // faint after shrinking, and without this they would be cut off.
  const SEED = 0.5;
  const GROW = 0.18;
  const label = new Int32Array(w * h).fill(-1);
  const comps = [];
  for (let start = 0; start < w * h; start++) {
    if (soft[start] < SEED || label[start] >= 0) continue;
    const id = comps.length;
    const stack = [start];
    label[start] = id;
    const c = { id, x0: w, y0: h, x1: -1, y1: -1, area: 0 };
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      const y = (i / w) | 0;
      c.area++;
      if (x < c.x0) c.x0 = x;
      if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y;
      if (y > c.y1) c.y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const j = ny * w + nx;
          if (soft[j] >= GROW && label[j] < 0) {
            label[j] = id;
            stack.push(j);
          }
        }
      }
    }
    comps.push(c);
  }
  let pieces = comps.filter((c) => c.area >= 3);
  if (pieces.length === 0) return [];
  // Join pieces that sit one above the other (the dot of an i or j, the two bars of =).
  pieces.sort((a, b) => a.x0 - b.x0);
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < pieces.length && !merged; i++) {
      for (let j = i + 1; j < pieces.length && !merged; j++) {
        const a = pieces[i];
        const b = pieces[j];
        const overlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + 1;
        const narrow = Math.min(a.x1 - a.x0 + 1, b.x1 - b.x0 + 1);
        if (overlap >= 0.6 * narrow) {
          pieces[i] = { id: a.id, ids: [...(a.ids ?? [a.id]), ...(b.ids ?? [b.id])], x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), area: a.area + b.area };
          pieces.splice(j, 1);
          merged = true;
        }
      }
    }
  }
  // A small piece right beside a big one is a bit of its stroke that came loose (a thin
  // hairline of the glyph, after shrinking): join it.
  const tall0 = Math.max(...pieces.map((p) => p.y1 - p.y0 + 1));
  for (let again = true; again; ) {
    again = false;
    for (let i = 0; i < pieces.length && !again; i++) {
      const a = pieces[i];
      if (a.y1 - a.y0 + 1 >= 0.5 * tall0) continue;
      for (let j = 0; j < pieces.length && !again; j++) {
        const b = pieces[j];
        if (i === j || b.y1 - b.y0 + 1 < 0.5 * tall0) continue;
        const dx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
        const dy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
        if (dx <= 2 && dy <= 2) {
          pieces[j] = { id: b.id, ids: [...(b.ids ?? [b.id]), ...(a.ids ?? [a.id])], x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1), area: a.area + b.area };
          pieces.splice(i, 1);
          again = true;
        }
      }
    }
  }
  pieces.sort((a, b) => a.x0 - b.x0);
  if (pieces.length > 3) return null;
  // A piece much smaller than the rest is a dot, a comma, a minus, a prime: not something
  // we read, and dropping it would turn "2.5" into "25". Leave such text unread.
  const tallest = Math.max(...pieces.map((p) => p.y1 - p.y0 + 1));
  if (pieces.some((p) => p.y1 - p.y0 + 1 < 0.5 * tallest)) return null;
  const glyphs = [];
  for (const p of pieces) {
    const gw = p.x1 - p.x0 + 1;
    const gh = p.y1 - p.y0 + 1;
    if (gh < 6 || gw < 2) return null; // too small to read honestly
    const ids = new Set(p.ids ?? [p.id]);
    const vals = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const i = (p.y0 + y) * w + p.x0 + x;
        // keep this piece's own pixels and soft pixels nobody else owns
        if (label[i] < 0 || ids.has(label[i])) vals[y * gw + x] = soft[i];
      }
    }
    glyphs.push(describeGlyph(vals, gw, gh));
  }
  return glyphs;
}

// ---------------------------------------------------------------------------------------
// Picture size
// ---------------------------------------------------------------------------------------

/**
 * Shrink an RGBA picture to w2 x h2 by averaging, so that every source pixel counts.
 * (Done one direction at a time: the average over a box is the average of row averages.)
 */
export function resample(img, w2, h2) {
  const { width: w, height: h, data } = img;
  const kx = w / w2;
  const ky = h / h2;
  const tmp = new Float32Array(w2 * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x2 = 0; x2 < w2; x2++) {
      const a = x2 * kx;
      const b = (x2 + 1) * kx;
      let sum0 = 0, sum1 = 0, sum2 = 0, sum3 = 0, wsum = 0;
      for (let x = Math.floor(a); x < Math.min(w, Math.ceil(b)); x++) {
        const wt = Math.min(b, x + 1) - Math.max(a, x);
        const p = (y * w + x) * 4;
        const al = data[p + 3] / 255;
        sum0 += data[p] * al * wt;
        sum1 += data[p + 1] * al * wt;
        sum2 += data[p + 2] * al * wt;
        sum3 += data[p + 3] * wt;
        wsum += wt;
      }
      const o = (y * w2 + x2) * 4;
      tmp[o] = sum0 / wsum;
      tmp[o + 1] = sum1 / wsum;
      tmp[o + 2] = sum2 / wsum;
      tmp[o + 3] = sum3 / wsum;
    }
  }
  const out = new Uint8ClampedArray(w2 * h2 * 4);
  for (let y2 = 0; y2 < h2; y2++) {
    const a = y2 * ky;
    const b = (y2 + 1) * ky;
    for (let x = 0; x < w2; x++) {
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, wsum = 0;
      for (let y = Math.floor(a); y < Math.min(h, Math.ceil(b)); y++) {
        const wt = Math.min(b, y + 1) - Math.max(a, y);
        const o = (y * w2 + x) * 4;
        s0 += tmp[o] * wt;
        s1 += tmp[o + 1] * wt;
        s2 += tmp[o + 2] * wt;
        s3 += tmp[o + 3] * wt;
        wsum += wt;
      }
      const o = (y2 * w2 + x) * 4;
      const alpha = s3 / wsum / 255;
      // the colors above were weighted by alpha; put them back to ordinary colors
      out[o] = alpha > 0 ? s0 / wsum / alpha : 255;
      out[o + 1] = alpha > 0 ? s1 / wsum / alpha : 255;
      out[o + 2] = alpha > 0 ? s2 / wsum / alpha : 255;
      out[o + 3] = Math.round(s3 / wsum);
    }
  }
  return { width: w2, height: h2, data: out };
}

/** The node size (pixels) the rest of the reader is happiest with. Bigger pictures are shrunk to it. */
const WORKING_RADIUS = 24;
const TOO_BIG_RADIUS = 34;
/** Size of the quick first look used to measure the nodes. */
const PREVIEW_SIDE = 480;

/**
 * Pictures come in every size (a screenshot of a zoomed-in page, a retina display...).
 * The reader's measurements assume nodes of ordinary size, so first take a quick look
 * at a small copy to measure the nodes; if they are big, shrink the picture until they
 * are about WORKING_RADIUS, and read that.
 */
function normalizeScale(img) {
  const side = Math.max(img.width, img.height);
  if (side <= PREVIEW_SIDE) return { img, scale: 1 };
  const k0 = PREVIEW_SIDE / side;
  const small = resample(img, Math.max(8, Math.round(img.width * k0)), Math.max(8, Math.round(img.height * k0)));
  const nodes = findNodes(buildInk(small));
  if (nodes.length === 0) return { img, scale: 1 };
  const rs = nodes.map((n) => n.r).sort((a, b) => a - b);
  const r = rs[rs.length >> 1] / k0; // median node radius in the full-size picture
  if (r <= TOO_BIG_RADIUS) return { img, scale: 1 };
  const k = WORKING_RADIUS / r;
  return { img: resample(img, Math.max(8, Math.round(img.width * k)), Math.max(8, Math.round(img.height * k))), scale: k };
}

// ---------------------------------------------------------------------------------------
// Text beside edges (weights, costs, names of edges)
// ---------------------------------------------------------------------------------------

/**
 * Find the text that belongs to each edge, as glyphs ready for reading:
 *   [{ edge, reads: [glyphs for upright text, glyphs for text along the edge | null] }]
 *
 * What is left once the nodes and the edges have been taken out of the picture is text.
 * (An edge label that sits on the line, in a white box, leaves a gap in the line; the
 * pieces of line on either side touch the nodes, the pieces of the label do not, and that
 * is how the two are told apart.) The leftover pieces are grouped into words, each word is
 * given to the edge it sits beside, and only if that choice is clear.
 */
export function edgeLabelCandidates(F, nodes, edges, dbg = null) {
  if (!nodes.length || !edges.length) return [];
  const { W, H, M, D } = F;
  const rs = nodes.map((n) => n.r).sort((a, b) => a - b);
  const R = rs[rs.length >> 1];
  const g = F.wG / 2 + 1.5;

  const stamp = (mask, cx, cy, rad) => {
    const r2 = rad * rad;
    for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(H - 1, Math.ceil(cy + rad)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(W - 1, Math.ceil(cx + rad)); x++) {
        if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2) mask[y * W + x] = 1;
      }
    }
  };

  const nodeMask = new Uint8Array(W * H);
  const nodeNear = new Uint8Array(W * H);
  for (const n of nodes) {
    stamp(nodeMask, n.x, n.y, n.r + 2.5);
    stamp(nodeNear, n.x, n.y, n.r + 5);
  }
  const band = new Uint8Array(W * H);
  const curves = edges.map((e) => {
    const A = nodes[e.a];
    const B = nodes[e.b];
    const f = pairFrame(A, B);
    const C = controlFor(f, e.h);
    const len = Math.max(f.c, f.c * Math.sqrt(1 + (16 * e.h * e.h) / (3 * f.c * f.c)));
    const N = Math.max(12, Math.ceil(len * 2));
    const pts = [];
    for (let i = 0; i <= N; i++) {
      const t = i / N;
      const p = quadAt(A, C, B, t);
      pts.push({ x: p.x, y: p.y, t });
      stamp(band, p.x, p.y, g);
    }
    return { A, B, C, pts, len };
  });

  // Ink that lies in an edge's band: the edge itself if the piece touches a node (or is
  // very long); otherwise it is part of some text lying on the edge.
  const components = (include) => {
    const label = new Int32Array(W * H).fill(-1);
    const out = [];
    for (let start = 0; start < W * H; start++) {
      if (!include(start) || label[start] >= 0) continue;
      const id = out.length;
      const stack = [start];
      label[start] = id;
      const c = { id, px: [], x0: W, y0: H, x1: -1, y1: -1, touches: false };
      while (stack.length) {
        const i = stack.pop();
        const x = i % W;
        const y = (i / W) | 0;
        c.px.push(i);
        if (x < c.x0) c.x0 = x;
        if (x > c.x1) c.x1 = x;
        if (y < c.y0) c.y0 = y;
        if (y > c.y1) c.y1 = y;
        if (nodeNear[i]) c.touches = true;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const j = ny * W + nx;
            if (label[j] < 0 && include(j)) {
              label[j] = id;
              stack.push(j);
            }
          }
        }
      }
      out.push(c);
    }
    return out;
  };

  const lineMask = new Uint8Array(W * H);
  for (const c of components((i) => F.Mw[i] && band[i] && !nodeMask[i])) {
    if (c.touches || Math.hypot(c.x1 - c.x0, c.y1 - c.y0) >= 3 * R) for (const i of c.px) lineMask[i] = 1;
  }

  if (dbg) dbg.masks = { W, H, line: Array.from(lineMask), band: Array.from(band), node: Array.from(nodeMask) };
  // Leftover ink = text (and arrowhead wings, and noise).
  let pieces = components((i) => M[i] && !nodeMask[i] && !lineMask[i]);
  pieces = pieces.filter((c) => {
    const w = c.x1 - c.x0 + 1;
    const h = c.y1 - c.y0 + 1;
    if (c.px.length < 4) return false;
    if (Math.max(w, h) >= 8 && c.px.length < 0.2 * w * h) return false; // a thin sliver beside a line
    if (h > 1.6 * R || w > 4 * R) return false;
    return true;
  });

  // Group pieces into words: close together relative to their size.
  const parent = pieces.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < pieces.length; i++) {
    for (let j = i + 1; j < pieces.length; j++) {
      const a = pieces[i];
      const b = pieces[j];
      const gap = Math.max(2 * g + 1.5, 0.45 * Math.max(a.y1 - a.y0 + 1, b.y1 - b.y0 + 1));
      const dx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
      const dy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
      if (dx <= gap && dy <= gap) parent[find(i)] = find(j);
    }
  }
  const groups = new Map();
  pieces.forEach((p, i) => {
    const k = find(i);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  });

  const claims = new Map(); // edge index -> clusters claiming it
  for (const ps of groups.values()) {
    const x0 = Math.min(...ps.map((p) => p.x0));
    const x1 = Math.max(...ps.map((p) => p.x1));
    const y0 = Math.min(...ps.map((p) => p.y0));
    const y1 = Math.max(...ps.map((p) => p.y1));
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    if (h < 6 || h > 1.6 * R || w > 4 * R) { dbg?.push({ x0, y0, x1, y1, why: 'size' }); continue; }
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const diag = Math.hypot(w, h);
    // not beside a node (text outside a node, or an arrowhead)
    if (nodes.some((n) => Math.hypot(n.x - cx, n.y - cy) < n.r + 0.5 * diag + 5)) { dbg?.push({ x0, y0, x1, y1, why: 'nearnode' }); continue; }
    // which edge is it beside?
    const reach = (c) => 0.5 * diag + g + 0.6 * h + 3;
    const near = [];
    curves.forEach((c, k) => {
      let best = Infinity;
      let bt = 0;
      for (const p of c.pts) {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d < best) (best = d), (bt = p.t);
      }
      if (best <= reach(c) && bt >= 0.15 && bt <= 0.85) near.push({ k, d: best, t: bt });
    });
    if (!near.length) { dbg?.push({ x0, y0, x1, y1, why: 'noedge' }); continue; }
    near.sort((a, b) => a.d - b.d);
    if (near.length > 1 && near[1].d < 1.35 * near[0].d + 4) { dbg?.push({ x0, y0, x1, y1, why: 'ambiguous', near }); continue; } // could be either edge: don't guess
    const pick = near[0];
    dbg?.push({ x0, y0, x1, y1, why: 'claim', k: pick.k, d: pick.d });
    if (!claims.has(pick.k)) claims.set(pick.k, []);
    claims.get(pick.k).push({ ps, x0, x1, y0, y1, cx, cy, t: pick.t });
  }

  const out = [];
  for (const [k, list] of claims) {
    if (list.length !== 1) continue; // two pieces of text for one edge: not sure which is the label
    const cl = list[0];
    const curve = curves[k];
    // direction of the edge where the text is
    const T = quadTangent(curve.A, curve.C, curve.B, cl.t);
    let theta = Math.atan2(T.y, T.x);
    if (Math.cos(theta) < -1e-6) theta += theta > 0 ? -Math.PI : Math.PI;
    if (Math.abs(Math.cos(theta)) < 1e-6) theta = -Math.PI / 2;
    const reads = [rasterRead(F, cl, nodeMask, lineMask, 0), Math.abs(theta) > 0.14 ? rasterRead(F, cl, nodeMask, lineMask, theta) : null];
    out.push({ edge: edges[k], reads });
  }
  return out;
}

/** Cut a word out of the picture, turned by `phi` radians so that it reads left to right, and split it into glyphs. */
function rasterRead(F, cl, nodeMask, lineMask, phi) {
  const { W, H, D } = F;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  // The word's ink, and a 1 px fringe of its soft edge.
  const ink = new Set();
  let dmax = 0.2;
  for (const p of cl.ps) {
    for (const i of p.px) {
      ink.add(i);
      if (D[i] > dmax) dmax = D[i];
    }
  }
  const src = new Map();
  for (const i of ink) {
    const x = i % W;
    const y = (i / W) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (!src.has(j) && !nodeMask[j] && !lineMask[j]) src.set(j, Math.min(1, D[j] / dmax));
      }
    }
  }
  // Bounds of the word in its own frame (u along the text, v across it).
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const i of ink) {
    const dx = (i % W) - cl.cx;
    const dy = ((i / W) | 0) - cl.cy;
    const u = dx * cos + dy * sin;
    const v = -dx * sin + dy * cos;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  const pad = 2;
  const w = Math.ceil(u1 - u0) + 1 + 2 * pad;
  const h = Math.ceil(v1 - v0) + 1 + 2 * pad;
  if (w > 200 || h > 100) return null;
  const sample = (x, y) => {
    const xf = Math.floor(x);
    const yf = Math.floor(y);
    const fx = x - xf;
    const fy = y - yf;
    const at = (xx, yy) => src.get(yy * W + xx) ?? 0;
    return at(xf, yf) * (1 - fx) * (1 - fy) + at(xf + 1, yf) * fx * (1 - fy) + at(xf, yf + 1) * (1 - fx) * fy + at(xf + 1, yf + 1) * fx * fy;
  };
  const raster = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const u = u0 - pad + i;
      const v = v0 - pad + j;
      raster[j * w + i] = sample(cl.cx + u * cos - v * sin, cl.cy + u * sin + v * cos);
    }
  }
  // Turning blurs the strokes a little; stretch back to full strength.
  let top = 0;
  for (const v of raster) if (v > top) top = v;
  if (top > 0.2) for (let i = 0; i < raster.length; i++) raster[i] = Math.min(1, raster[i] / top);
  return glyphsFromRaster(raster, w, h);
}

/** Read the text of every candidate (see edgeLabelCandidates) and set `text` on its edge. */
export function readEdgeLabels(cands) {
  // Upright and along-the-edge readings go into one pool so that they share the figure's alphabet.
  const pool = [];
  cands.forEach((c, i) => c.reads.forEach((r, v) => { if (r && r.length) pool.push({ i, v, glyphs: r }); }));
  const texts = readLabels(pool.map((p) => p.glyphs), { prior: 'digits' });
  const byCand = cands.map(() => []);
  pool.forEach((p, k) => { if (texts[k]) byCand[p.i].push(texts[k]); });
  cands.forEach((c, i) => {
    const t = byCand[i];
    c.edge.text = t.length && t.every((x) => x === t[0]) ? t[0] : '';
  });
}

// ---------------------------------------------------------------------------------------
// The whole pipeline
// ---------------------------------------------------------------------------------------

/**
 * Read a graph from `img` ({ width, height, data: RGBA bytes }).
 * Returns { nodes, edges, loops, size: {w, h}, ms }. Positions are pixels of `img`.
 */
export async function readGraphImage(original, opts = {}) {
  const t0 = performance.now();
  const { img, scale } = normalizeScale(original);
  const F = buildInk(img);
  const debug = opts.debug ? {} : null;
  const debugOut = {};
  const nodes = findNodes(F, debug);
  const edges = findEdges(F, nodes);
  findDirections(F, nodes, edges);

  // Names inside the nodes.
  if (opts.text !== false) {
    await loadTemplates();
    const glyphs = nodes.map((n) => nodeGlyphs(F, n));
    const texts = readLabels(glyphs.map((g) => g ?? []));
    nodes.forEach((n, i) => {
      n.text = texts[i];
      n.hadText = glyphs[i] === null || glyphs[i].length > 0;
      if (opts.debugText) n.read = glyphs[i] === null ? null : glyphs[i].map((g) => ({ ...matchGlyph(g), ctx: matchGlyph(g, '0123456789'), w: g.w, h: g.h }));
    });
  }
  // Weights and other text beside the edges.
  if (opts.text !== false && opts.edgeText !== false) {
    const dbgE = opts.debugEdgeText ? [] : null;
    const cands = edgeLabelCandidates(F, nodes, edges, dbgE);
    if (dbgE) debugOut.edgeText = { groups: dbgE, masks: dbgE.masks, cands: cands.map((c) => ({ edge: edges.indexOf(c.edge), reads: c.reads.map((r) => (r ? r.map((g) => ({ ...matchGlyph(g), ctx: matchGlyph(g, '0123456789'), w: g.w, h: g.h })) : null)) })) };
    readEdgeLabels(cands);
    for (const e of edges) if (e.text === undefined) e.text = '';
  }
  // Report everything in pixels of the ORIGINAL picture.
  if (scale !== 1) {
    for (const n of nodes) {
      n.x /= scale;
      n.y /= scale;
      n.r /= scale;
    }
    for (const e of edges) {
      e.apex.x /= scale;
      e.apex.y /= scale;
      e.h /= scale;
    }
  }
  return { nodes, edges, loops: [], size: { w: original.width, h: original.height }, scale, ms: performance.now() - t0, debug, debugOut };
}

/** For debugging and tuning: how well each bulge h fits between nodes i and j. */
export function coverProfile(F, nodes, i, j, hs) {
  const A = nodes[i];
  const B = nodes[j];
  const f = pairFrame(A, B);
  const near = nodes.filter((k, idx) => idx !== i && idx !== j && Math.hypot(k.x - f.mx, k.y - f.my) < f.c * 0.7 + 2 + k.r);
  return hs.map((h) => {
    const r = curveCover(F, A, B, f, h, near, 0);
    return r ? { h, cover: r.cover, valid: r.valid, gaps: r.gaps.map((g) => ({ n: g.n, x: Math.round(g.x), y: Math.round(g.y) })) } : { h, cover: null };
  });
}
