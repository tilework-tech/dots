/**
 * The render camera: a world-to-screen transform that fits the match's fixed
 * world rectangle into a variable canvas viewport while preserving aspect ratio.
 * Leftover space becomes centered letterbox / pillarbox bars. All functions are
 * pure; device-pixel scaling is the app boundary's concern — it sizes the canvas
 * backing store and passes those dimensions in as the viewport, so the projected
 * coordinates are already in device pixels.
 */

/** Canvas viewport size in pixels (the drawing-buffer dimensions). */
export interface Viewport {
  width: number;
  height: number;
}

/** World rectangle size in world units (e.g. a `MapLayout`'s width/height). */
export interface WorldSize {
  width: number;
  height: number;
}

export interface Camera {
  /** World-units-to-pixels scale factor (uniform on both axes). */
  scale: number;
  /** Pixels added to a scaled world x to center the fit horizontally. */
  offsetX: number;
  /** Pixels added to a scaled world y to center the fit vertically. */
  offsetY: number;
  /**
   * When true, the view is rotated 180° about the world-rectangle center, so a
   * player fights with their own base near them. This is a point reflection of
   * each world point through the center (`p → (worldWidth − x, worldHeight − y)`)
   * applied before the projection — the scale stays positive (radii unchanged),
   * and because the reflection is its own inverse the same branch inverts input.
   */
  flip: boolean;
  /** World-rectangle width — the x reflection axis for a flipped view. */
  worldWidth: number;
  /** World-rectangle height — the y reflection axis for a flipped view. */
  worldHeight: number;
}

/**
 * Fit `world` inside `viewport` (optionally inset by `padding` pixels on every
 * side), preserving aspect ratio via the axis-limiting scale and centering the
 * result so the unused axis shows equal bars. Passing `flip` rotates the view
 * 180° about the world center; because a half-turn maps the world rectangle onto
 * itself, the fit (scale + letterbox offsets) is identical either way.
 */
export function fitCamera(world: WorldSize, viewport: Viewport, padding = 0, flip = false): Camera {
  const availWidth = viewport.width - 2 * padding;
  const availHeight = viewport.height - 2 * padding;
  // Never go negative: a viewport too small for the padding would otherwise
  // yield a negative scale (and negative shape radii, which canvas rejects).
  const scale = Math.max(0, Math.min(availWidth / world.width, availHeight / world.height));
  return {
    scale,
    offsetX: (viewport.width - world.width * scale) / 2,
    offsetY: (viewport.height - world.height * scale) / 2,
    flip,
    worldWidth: world.width,
    worldHeight: world.height,
  };
}

/** Keep a map large enough to cover the viewport flush with either edge. */
export function boundedOffset(offset: number, extent: number, available: number): number {
  return Math.max(available - extent, Math.min(0, offset));
}

/** Shake only the drawn camera. Pass a viewport to constrain the displacement to the map. */
export function shakeCamera(cam: Camera, viewport: Viewport | null, delta: { x: number; y: number }): Camera {
  const x = cam.offsetX + delta.x;
  const y = cam.offsetY + delta.y;
  return {
    ...cam,
    offsetX: viewport ? boundedOffset(x, cam.worldWidth * cam.scale, viewport.width) : x,
    offsetY: viewport ? boundedOffset(y, cam.worldHeight * cam.scale, viewport.height) : y,
  };
}

/** Project a world-space point to its screen (pixel) position. */
export function worldToScreen(cam: Camera, point: { x: number; y: number }): { x: number; y: number } {
  const x = cam.flip ? cam.worldWidth - point.x : point.x;
  const y = cam.flip ? cam.worldHeight - point.y : point.y;
  return {
    x: x * cam.scale + cam.offsetX,
    y: y * cam.scale + cam.offsetY,
  };
}

/**
 * {@link worldToScreen} into `out` (returned), for per-frame loops that project many
 * points and must not allocate one object per point.
 */
export function worldToScreenInto(cam: Camera, point: { x: number; y: number }, out: { x: number; y: number }): { x: number; y: number } {
  const x = cam.flip ? cam.worldWidth - point.x : point.x;
  const y = cam.flip ? cam.worldHeight - point.y : point.y;
  out.x = x * cam.scale + cam.offsetX;
  out.y = y * cam.scale + cam.offsetY;
  return out;
}

/** Scale a world-space length (e.g. a radius) to pixels — scale only, no offset. */
export function worldLengthToScreen(cam: Camera, length: number): number {
  return length * cam.scale;
}

/**
 * Project a screen (pixel) position back to world space — the inverse of
 * {@link worldToScreen}, so a thumb's screen coordinates can drive world orders.
 * At `scale === 0` (a viewport too small to fit the world) the inverse is
 * undefined; it returns the world origin so a stray pointer on a not-yet-sized
 * canvas yields a finite point rather than `NaN` / `Infinity`.
 */
export function screenToWorld(cam: Camera, point: { x: number; y: number }): { x: number; y: number } {
  if (cam.scale <= 0) return { x: 0, y: 0 };
  const x = (point.x - cam.offsetX) / cam.scale;
  const y = (point.y - cam.offsetY) / cam.scale;
  // Undo the flip with the same reflection: it is its own inverse, so a flipped
  // render camera and this inverse stay consistent for pointer input.
  return {
    x: cam.flip ? cam.worldWidth - x : x,
    y: cam.flip ? cam.worldHeight - y : y,
  };
}
