// glyphs.js — read short pieces of text (a node's name, an edge's weight) from pixels.
//
// There is no network, no model and no big OCR library here. Instead:
//
//   * The same text in many typefaces looks alike once squashed to a tiny grid, so each
//     candidate character (0-9, a-z, A-Z) is drawn by the browser in a handful of fonts,
//     and every drawing is shrunk to a 16 x 16 grid of gray values.
//   * A letter cut out of the picture is shrunk to the same grid and compared with all of
//     those by "cosine similarity" (do the two grids put their ink in the same places?).
//   * We only believe a reading when the best match is both GOOD and CLEARLY better
//     than the best match for any other character. Anything else is left unread. An
//     unread name is blank in the editor, which is what was asked for: better blank
//     than wrong.
//   * Labels in one figure usually share an alphabet (all numbers, or all lowercase
//     letters). Once the clear readings show that, a doubtful glyph is only compared
//     with that alphabet, which settles "1 or l?", "0 or O?", "c or C?" the way the
//     rest of the figure does. (readLabels does this.)

export const GRID = 16;
const ALPHABETS = {
  digits: '0123456789',
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
};
const ALL_CHARS = ALPHABETS.digits + ALPHABETS.lower + ALPHABETS.upper;

// Typefaces to compare against: [family, style, weight, mathItalic?].
// The embedded ones (fontdata.js) are the same on every computer; the system ones are only
// a fallback if the embedded fonts cannot be loaded.
const EMBEDDED_FONTS = [
  ['GRoman', 'normal', 'normal'], // Latin Modern Roman: what LaTeX figures use
  ['GRoman', 'italic', 'normal'],
  ['GRoman', 'normal', 'bold'],
  ['GMathIt', 'normal', 'normal', true], // TeX math italic: $v_1$, $x$ ...
  ['GSans', 'normal', 'normal'],
  ['GSans', 'normal', 'bold'],
  ['GSans', 'italic', 'normal'],
  ['GMono', 'normal', 'normal'],
  ['GTimes', 'normal', 'normal'], // Times-like
  ['GTimes', 'italic', 'normal'],
  ['GTimes', 'normal', 'bold'],
  ['GArial', 'normal', 'normal'], // Arial / Helvetica-like
  ['GArial', 'normal', 'bold'],
  ['GArial', 'italic', 'normal'],
  ['GDejaVu', 'normal', 'normal'],
];
const SYSTEM_FONTS = [
  ['serif', 'normal', 'normal'],
  ['serif', 'italic', 'normal'],
  ['serif', 'normal', 'bold'],
  ['sans-serif', 'normal', 'normal'],
  ['sans-serif', 'normal', 'bold'],
  ['sans-serif', 'italic', 'normal'],
  ['monospace', 'normal', 'normal'],
];
let FONTS = SYSTEM_FONTS;

/** The character as it is typed in a math-italic font (Unicode "mathematical italic" letters). */
function mathItalic(ch) {
  if (ch === 'h') return '\u210E';
  if (ch >= 'a' && ch <= 'z') return String.fromCodePoint(0x1d44e + ch.charCodeAt(0) - 97);
  if (ch >= 'A' && ch <= 'Z') return String.fromCodePoint(0x1d434 + ch.charCodeAt(0) - 65);
  return ch;
}

let fontsLoading = null;
/**
 * Load the embedded typefaces and build the templates. Call (and await) this once before
 * reading text; it is cheap to call again. If the fonts cannot be loaded the reader still
 * works, with the typefaces the system has.
 */
export function loadTemplates() {
  if (!fontsLoading) {
    fontsLoading = (async () => {
      try {
        const { FONT_FILES } = await import('./fontdata.js');
        await Promise.all(
          FONT_FILES.map(async (f) => {
            const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
            const face = new FontFace(f.family, bytes.buffer, { style: f.style, weight: f.weight });
            await face.load();
            document.fonts.add(face);
          }),
        );
        FONTS = EMBEDDED_FONTS;
      } catch {
        FONTS = SYSTEM_FONTS;
      }
      templateCache = null;
      getTemplates();
    })();
  }
  return fontsLoading;
}

/** How sure we must be. Tuned on generated figures (see tests); both must hold. */
export const THRESHOLDS = { minScore: 0.75, minMargin: 0.08 };

let templateCache = null;

/** Shrink a w x h grid of 0..1 values to GRID x GRID by averaging, then blur it slightly. */
export function toGrid(values, w, h) {
  const out = new Float32Array(GRID * GRID);
  for (let gy = 0; gy < GRID; gy++) {
    const y0 = (gy * h) / GRID;
    const y1 = ((gy + 1) * h) / GRID;
    for (let gx = 0; gx < GRID; gx++) {
      const x0 = (gx * w) / GRID;
      const x1 = ((gx + 1) * w) / GRID;
      let sum = 0;
      let wsum = 0;
      for (let y = Math.floor(y0); y < Math.min(h, Math.ceil(y1)); y++) {
        const wy = Math.min(y1, y + 1) - Math.max(y0, y);
        for (let x = Math.floor(x0); x < Math.min(w, Math.ceil(x1)); x++) {
          const wx = Math.min(x1, x + 1) - Math.max(x0, x);
          sum += values[y * w + x] * wy * wx;
          wsum += wy * wx;
        }
      }
      out[gy * GRID + gx] = wsum ? sum / wsum : 0;
    }
  }
  return blur(out);
}

function blur(g) {
  const out = new Float32Array(GRID * GRID);
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= GRID || yy >= GRID) continue;
          const wgt = dx === 0 && dy === 0 ? 2 : 1;
          s += g[yy * GRID + xx] * wgt;
          n += wgt;
        }
      }
      out[y * GRID + x] = s / n;
    }
  }
  return out;
}

/** Subtract the mean and scale to unit length, so that a dot product is a cosine. */
function normalize(g) {
  let mean = 0;
  for (const v of g) mean += v;
  mean /= g.length;
  let norm = 0;
  const out = new Float32Array(g.length);
  for (let i = 0; i < g.length; i++) {
    out[i] = g[i] - mean;
    norm += out[i] * out[i];
  }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

/**
 * Draw every candidate character in every typeface and keep its 16 x 16 grid and its
 * shape (width / height). Needs a canvas, so this runs in the browser; it is done once.
 */
export function getTemplates() {
  if (templateCache) return templateCache;
  const S = 80; // size to draw at
  const canvas = typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), { width: S * 2, height: S * 2 }) : new OffscreenCanvas(S * 2, S * 2);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const entries = [];
  for (const ch of ALL_CHARS) {
    for (const [family, style, weight, math] of FONTS) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, S * 2, S * 2);
      ctx.fillStyle = '#000';
      ctx.font = `${style} ${weight} ${S}px ${family}`;
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(math ? mathItalic(ch) : ch, S / 2, S * 1.4);
      const data = ctx.getImageData(0, 0, S * 2, S * 2).data;
      const ink = new Float32Array(S * 2 * S * 2);
      let x0 = S * 2, y0 = S * 2, x1 = -1, y1 = -1;
      for (let y = 0; y < S * 2; y++) {
        for (let x = 0; x < S * 2; x++) {
          const v = 1 - data[(y * S * 2 + x) * 4] / 255;
          ink[y * S * 2 + x] = v;
          if (v > 0.5) {
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
        }
      }
      if (x1 < 0) continue;
      const w = x1 - x0 + 1;
      const h = y1 - y0 + 1;
      const crop = new Float32Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) crop[y * w + x] = ink[(y0 + y) * S * 2 + x0 + x];
      entries.push({ ch, font: family + style + weight, vec: normalize(toGrid(crop, w, h)), aspect: w / h });
    }
  }
  templateCache = { entries, rivals: new Map() };
  return templateCache;
}

/**
 * Characters that can look like `ch` in some pair of typefaces: Map other -> similarity
 * (the best match between any drawing of one and any drawing of the other, aspect
 * corrected). Worked out on demand and remembered with the templates.
 */
export function lookAlikes(ch) {
  const cache = getTemplates();
  if (cache.rivals.has(ch)) return cache.rivals.get(ch);
  const mine = cache.entries.filter((t) => t.ch === ch);
  const best = new Map();
  for (const t of cache.entries) {
    if (t.ch === ch) continue;
    let top = best.get(t.ch) ?? -1;
    for (const m of mine) {
      let dot = 0;
      for (let k = 0; k < m.vec.length; k++) dot += m.vec[k] * t.vec[k];
      const squash = Math.min(0.35, 0.45 * Math.abs(Math.log(m.aspect / t.aspect)));
      if (dot - squash > top) top = dot - squash;
    }
    best.set(t.ch, top);
  }
  cache.rivals.set(ch, best);
  return best;
}

/**
 * Compare one cut-out glyph (`vec` from normalize(toGrid(..)), `aspect` = width/height)
 * with the templates, using only the characters in `allowed` (a string).
 * Returns { ch, score, margin } for the best character: its similarity, and how much
 * better it is than the best OTHER character.
 */
export function matchGlyph(glyph, allowed = ALL_CHARS) {
  const { entries } = getTemplates();
  const best = new Map();
  for (const t of entries) {
    if (!allowed.includes(t.ch)) continue;
    let dot = 0;
    for (let i = 0; i < t.vec.length; i++) dot += t.vec[i] * glyph.vec[i];
    // Penalize a different shape (a tall thin "1" is not a squat "0").
    const squash = Math.min(0.35, 0.45 * Math.abs(Math.log(glyph.aspect / t.aspect)));
    const score = dot - squash;
    if (!best.has(t.ch) || score > best.get(t.ch)) best.set(t.ch, score);
  }
  const ranked = [...best.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length === 0) return { ch: '', score: 0, margin: 0, h: glyph.h };
  return { ch: ranked[0][0], score: ranked[0][1], margin: ranked.length > 1 ? ranked[0][1] - ranked[1][1] : 1, h: glyph.h };
}

/**
 * How sure we must be of a glyph this many pixels tall. The smaller the letter, the less
 * of its shape is left, and the more different letters look alike (an e and a c, at nine
 * pixels), so small glyphs must match much better before they are believed.
 */
export function thresholdsFor(height) {
  if (height >= 12) return THRESHOLDS;
  if (height >= 10) return { minScore: THRESHOLDS.minScore + 0.05, minMargin: THRESHOLDS.minMargin + 0.03 };
  return { minScore: THRESHOLDS.minScore + 0.13, minMargin: THRESHOLDS.minMargin + 0.07 };
}

/** Is this reading trustworthy? */
export const confident = (m) => {
  const t = thresholdsFor(m.h ?? 99);
  return m.ch !== '' && m.score >= t.minScore && m.margin >= t.minMargin;
};

/**
 * Turn one cut-out glyph (soft ink values 0..1, w x h) into the form matchGlyph wants.
 */
export function describeGlyph(values, w, h) {
  return { vec: normalize(toGrid(values, w, h)), aspect: w / h, w, h };
}

/** Which alphabet is this string written in? 'digits', 'lower', 'upper' or 'mixed'. */
export function alphabetOf(text) {
  if (!text) return null;
  if (/^[0-9]+$/.test(text)) return 'digits';
  if (/^[a-z]+$/.test(text)) return 'lower';
  if (/^[A-Z]+$/.test(text)) return 'upper';
  return 'mixed';
}

/** Two characters at least this alike (in some pair of typefaces) can be mistaken for each other. */
export const LOOK_ALIKE = 0.78;

/**
 * Can this character be told apart from every character of ANOTHER alphabet without
 * knowing the alphabet? ("1" cannot: it looks like l and I. "4" can.) Characters that
 * look like a neighbor in their own alphabet are left to the margin test instead.
 */
export function standsAlone(ch) {
  const own = alphabetOf(ch);
  for (const [other, sim] of lookAlikes(ch)) {
    if (sim >= LOOK_ALIKE && alphabetOf(other) !== own) return false;
  }
  return true;
}

/**
 * The alphabets a confident reading could belong to: its own, and those of every
 * character it can be mistaken for. ("8" could be a digit or a capital B.)
 */
function possibleAlphabets(m) {
  const set = new Set([alphabetOf(m.ch)]);
  for (const [other, sim] of lookAlikes(m.ch)) if (sim >= LOOK_ALIKE) set.add(alphabetOf(other));
  return set;
}

/**
 * Read many labels from the same figure. `labels` is an array; each item is a list of
 * glyphs (from describeGlyph), left to right. Returns an array of strings ('' where
 * unreadable), same order.
 *
 * 1. Every glyph is compared with every character. A glyph is "firm" if the reading is
 *    clear and it cannot be mistaken for a character of another alphabet.
 * 2. Every clearly read label says which alphabets (digits, lowercase, uppercase) it
 *    could be written in; the figure's alphabet is the one they all allow. If that is
 *    still two or more (every label is an 8 or a 5...), `prior` breaks the tie, if given
 *    (edge weights are numbers); otherwise the figure has no known alphabet.
 * 3. The glyphs that could be mistaken (1 / l / I, 0 / O, c / C ...) are then compared
 *    with that alphabet alone. With no agreed alphabet, they stay unread.
 *
 * A label is only returned when every one of its glyphs was read; otherwise it is ''.
 */
export function readLabels(labels, { maxChars = 3, prior = null } = {}) {
  const first = labels.map((glyphs) => glyphs.map((g) => matchGlyph(g)));
  const firm = first.map((ms) => ms.map((m) => confident(m) && standsAlone(m.ch)));

  let figureSet = null; // alphabets every clearly read label allows
  let voters = 0;
  let mixed = false;
  const local = first.map((ms) => {
    if (!ms.length || ms.length > maxChars || !ms.every(confident)) return null;
    let allow = null;
    for (const m of ms) {
      const s = possibleAlphabets(m);
      allow = allow ? new Set([...allow].filter((a) => s.has(a))) : s;
    }
    if (allow.size === 0) mixed = true;
    else {
      voters++;
      figureSet = figureSet ? new Set([...figureSet].filter((a) => allow.has(a))) : new Set(allow);
    }
    return allow;
  });
  let figure = null;
  if (voters >= 2 && !mixed && figureSet && figureSet.size > 0) {
    if (figureSet.size === 1) figure = [...figureSet][0];
    else if (prior && figureSet.has(prior)) figure = prior;
  }

  return labels.map((glyphs, i) => {
    if (!glyphs.length || glyphs.length > maxChars) return '';
    if (first[i].every((m, k) => firm[i][k])) return first[i].map((m) => m.ch).join('');
    // Some glyph is doubtful: it needs an alphabet to be judged against.
    const own = local[i] && local[i].size === 1 ? [...local[i]][0] : null; // a label whose own glyphs agree
    const alphabet = figure ?? own;
    if (!alphabet || (figure && local[i] && !local[i].has(figure))) return '';
    const allowed = ALPHABETS[alphabet];
    let out = '';
    for (let k = 0; k < glyphs.length; k++) {
      if (firm[i][k]) {
        out += first[i][k].ch;
        continue;
      }
      const again = matchGlyph(glyphs[k], allowed);
      if (!confident(again)) return '';
      out += again.ch;
    }
    return out;
  });
}
