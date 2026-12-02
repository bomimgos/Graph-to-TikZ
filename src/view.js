// view.js — the camera. Maps between "world" coordinates (where nodes live, and
// what the TikZ export will use) and "screen" coordinates (CSS pixels on the canvas).
//
//   screen = world * scale + (tx, ty)
//
// Panning changes (tx, ty). Zooming changes scale. The model never knows about this.

export class View {
  constructor() {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.minScale = 0.1;
    this.maxScale = 10;
    this.zoomSpeed = 0.0015; // bigger = each wheel notch zooms more
  }

  screenToWorld(p) {
    return { x: (p.x - this.tx) / this.scale, y: (p.y - this.ty) / this.scale };
  }

  worldToScreen(p) {
    return { x: p.x * this.scale + this.tx, y: p.y * this.scale + this.ty };
  }

  panBy(dx, dy) {
    this.tx += dx;
    this.ty += dy;
  }

  /**
   * Zoom by `factor`, keeping the world point under the cursor fixed.
   * Intuition: you zoom toward what you're pointing at, so that spot must not
   * slide. Solve  screenPt = world * newScale + newT  for newT, using
   * world = (screenPt - oldT) / oldScale, which gives
   *   newT = screenPt - (screenPt - oldT) * (newScale / oldScale).
   */
  zoomAt(screenPt, factor) {
    const newScale = Math.max(this.minScale, Math.min(this.maxScale, this.scale * factor));
    const k = newScale / this.scale; // the factor actually applied, after clamping
    this.tx = screenPt.x - (screenPt.x - this.tx) * k;
    this.ty = screenPt.y - (screenPt.y - this.ty) * k;
    this.scale = newScale;
  }

  /**
   * Make sure a world-space box is on screen. `bounds` = {minX, minY, maxX, maxY},
   * `w`/`h` = canvas size in CSS pixels, `margin` = breathing room in pixels.
   * If the box is already fully visible, nothing changes. Otherwise center it,
   * and zoom OUT (never in) just enough if it is too big to fit at the current zoom.
   */
  reveal(bounds, w, h, margin) {
    const topLeft = this.worldToScreen({ x: bounds.minX, y: bounds.minY });
    const bottomRight = this.worldToScreen({ x: bounds.maxX, y: bounds.maxY });
    if (topLeft.x >= margin && topLeft.y >= margin && bottomRight.x <= w - margin && bottomRight.y <= h - margin) {
      return;
    }
    const bw = Math.max(1, bounds.maxX - bounds.minX);
    const bh = Math.max(1, bounds.maxY - bounds.minY);
    const fit = Math.min((w - 2 * margin) / bw, (h - 2 * margin) / bh);
    this.scale = Math.max(this.minScale, Math.min(this.scale, fit));
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cy = (bounds.minY + bounds.maxY) / 2;
    this.tx = w / 2 - cx * this.scale;
    this.ty = h / 2 - cy * this.scale;
  }
}
