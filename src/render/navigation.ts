import { boundedOffset, screenToWorld, worldToScreen } from './camera';
import type { Camera, Viewport, WorldSize } from './camera';
import type { Vec2 } from '../core/vec2';

interface WheelInput {
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  ctrlKey: boolean;
}

const WHEEL_LINE_PX = 20;

/** Local view state only; never enters simulation orders or replay state. */
export class MapNavigation {
  zoom = 1;
  center: Vec2;
  constructor(readonly world: WorldSize, readonly flip = false) {
    this.center = { x: world.width / 2, y: world.height / 2 };
  }

  /** At full zoom-out the map covers both axes. Only the overflow can scroll. */
  private coverScale(viewport: Viewport): number {
    if (viewport.width <= 0 || viewport.height <= 0) return 0;
    return Math.max(viewport.width / this.world.width, viewport.height / this.world.height);
  }

  camera(viewport: Viewport): Camera {
    const scale = this.coverScale(viewport) * this.zoom;
    const cam = {
      scale, offsetX: 0, offsetY: 0, flip: this.flip,
      worldWidth: this.world.width, worldHeight: this.world.height,
    };
    const p = worldToScreen(cam, this.center);
    cam.offsetX = boundedOffset(viewport.width / 2 - p.x, this.world.width * scale, viewport.width);
    cam.offsetY = boundedOffset(viewport.height / 2 - p.y, this.world.height * scale, viewport.height);
    return cam;
  }

  /** Return to the centre at maximum zoom-out. */
  reset(): void {
    this.zoom = 1;
    this.center = { x: this.world.width / 2, y: this.world.height / 2 };
  }

  /** Whether the view can pan at all: the map overflows either axis. */
  pannable(viewport: Viewport): boolean {
    const room = this.panRoom(viewport);
    return room.left || room.right || room.up || room.down;
  }

  /** Move the view by `velocity` (CSS pixels per second) for `dt` seconds, within the pan bounds. */
  pan(viewport: Viewport, velocity: Vec2, dt: number): void {
    const middle = { x: viewport.width / 2, y: viewport.height / 2 };
    this.transform(viewport, middle, { x: middle.x - velocity.x * dt, y: middle.y - velocity.y * dt }, 1);
  }

  /** Scroll the view in CSS pixels. Trackpad pinches arrive as Ctrl+wheel. */
  wheel(viewport: Viewport, anchor: Vec2, input: WheelInput): void {
    // Read deltaMode first so browsers report the deltas in the indicated units.
    const { deltaMode, deltaX, deltaY, ctrlKey } = input;
    const pixels = (delta: number, page: number) =>
      delta * (deltaMode === 1 ? WHEEL_LINE_PX : deltaMode === 2 ? page : 1);
    const dy = pixels(deltaY, viewport.height);
    if (ctrlKey) {
      const factor = Math.exp(-Math.max(-100, Math.min(100, dy)) * 0.005);
      this.transform(viewport, anchor, anchor, factor);
    } else {
      this.transform(viewport, anchor, { x: anchor.x - pixels(deltaX, viewport.width), y: anchor.y - dy });
    }
  }

  /** Keep the grabbed world point under the pointer as far as the map edges allow. */
  transform(viewport: Viewport, from: Vec2, to: Vec2, factor = 1): void {
    const before = this.camera(viewport);
    if (before.scale <= 0) return;
    const anchor = screenToWorld(before, from);
    this.zoom = Math.max(1, Math.min(6, this.zoom * factor));
    const scale = this.coverScale(viewport) * this.zoom;
    if (scale <= 0) return;
    const sign = this.flip ? -1 : 1;
    this.center = {
      x: anchor.x + sign * (viewport.width / 2 - to.x) / scale,
      y: anchor.y + sign * (viewport.height / 2 - to.y) / scale,
    };
    this.center = screenToWorld(this.camera(viewport), { x: viewport.width / 2, y: viewport.height / 2 });
  }

  /** Directions with at least half a screen pixel of map still outside the viewport. */
  panRoom(viewport: Viewport): PanRoom {
    const cam = this.camera(viewport);
    return {
      left: cam.offsetX < -ROOM_EPSILON,
      right: cam.offsetX + this.world.width * cam.scale > viewport.width + ROOM_EPSILON,
      up: cam.offsetY < -ROOM_EPSILON,
      down: cam.offsetY + this.world.height * cam.scale > viewport.height + ROOM_EPSILON,
    };
  }
}

/** Directions, in screen space, the view can still pan toward. */
export interface PanRoom { left: boolean; right: boolean; up: boolean; down: boolean }

/** Screen pixels of pan left before an edge counts as reached. */
const ROOM_EPSILON = 0.5;

/** Suppress troop input for the entire multi-touch session, including its last finger. */
export class NavigationPointers {
  readonly points = new Map<number, Vec2>();
  navigating = false;
  down(id: number, point: Vec2): void {
    this.points.set(id, point);
    if (this.points.size > 1) this.navigating = true;
  }
  up(id: number): void {
    this.points.delete(id);
    if (this.points.size === 0) this.navigating = false;
  }
  pair(): { center: Vec2; distance: number } | null {
    const [a, b] = [...this.points.values()];
    return a && b ? {
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    } : null;
  }
}

/** Width in CSS pixels of the band along each canvas edge that pans the view. */
export const EDGE_PAN_BAND = 24;
/** Top edge-pan speed in CSS pixels per second, reached at the canvas edge. */
export const EDGE_PAN_SPEED = 600;
/** Share of the top speed at the inner edge of the band. */
const EDGE_PAN_MIN = 0.25;

export interface EdgePanInput {
  /** Pointer position in CSS pixels relative to the canvas. */
  point: Vec2;
  /** Canvas size in CSS pixels. */
  viewport: Viewport;
  /** `PointerEvent.pointerType` of the pointer at `point`. */
  pointerType: string;
  /** True while that pointer is drawing a route (and holds pointer capture). */
  dragging: boolean;
  /** Whether the view can pan at all ({@link MapNavigation.pannable}). */
  pannable: boolean;
}

/**
 * RTS-style edge scrolling: the view velocity, in CSS pixels per second, for a
 * pointer near the canvas edge. A resting mouse pans only while inside the canvas;
 * a route drag of any pointer type also pans past the edge, where it is captured.
 * Corners pan diagonally at the larger axis speed. Zero when the view cannot pan.
 */
export function edgePanVelocity({ point, viewport, pointerType, dragging, pannable }: EdgePanInput): Vec2 {
  const none = { x: 0, y: 0 };
  if (!pannable) return none;
  if (!dragging) {
    if (pointerType !== 'mouse') return none;
    if (point.x < 0 || point.y < 0 || point.x > viewport.width || point.y > viewport.height) return none;
  }
  return diagonal(
    edgeAxis(point.x, 0, viewport.width, EDGE_PAN_BAND),
    edgeAxis(point.y, 0, viewport.height, EDGE_PAN_BAND),
  );
}

/** Signed speed along one axis for a point within `band` of `start` or `end` (full speed at or past them). */
function edgeAxis(p: number, start: number, end: number, band: number): number {
  const fromEnd = Math.min(p - start, end - p);
  if (fromEnd >= band) return 0;
  const depth = Math.min(1, 1 - fromEnd / band);
  return Math.sign(p - (start + end) / 2) * EDGE_PAN_SPEED * (EDGE_PAN_MIN + (1 - EDGE_PAN_MIN) * depth);
}

/** Combine the axis speeds; a corner pans diagonally at the larger axis speed. */
function diagonal(x: number, y: number): Vec2 {
  const length = Math.hypot(x, y);
  if (length === 0) return { x: 0, y: 0 };
  const scale = Math.max(Math.abs(x), Math.abs(y)) / length;
  return { x: x * scale, y: y * scale };
}

/** Seconds over which the pointer's movement is averaged into a fling's starting speed. */
const FLING_WINDOW = 0.08;
/** A pointer that rested this long before lifting does not fling. */
const FLING_REST = 0.05;
/** Seconds for a fling's speed to fall to about a third. */
const FLING_DECAY = 0.33;
/** Fling speed (CSS px/s) below which it stops; a fling starting slower never starts. */
const FLING_MIN = 40;
/** Fling speed cap (CSS px/s). */
const FLING_MAX = 5000;

/**
 * Momentum for a pan: {@link track} the point the map follows during the drag,
 * {@link release} at pointer up, then {@link step} each frame for how far the map coasts.
 */
export class PanFling {
  private samples: { at: Vec2; t: number }[] = [];
  private velocity: Vec2 = { x: 0, y: 0 };

  /** Whether the map is still coasting. */
  get moving(): boolean {
    return this.velocity.x !== 0 || this.velocity.y !== 0;
  }

  /** The point moving the map, at time `t` (seconds). */
  track(at: Vec2, t: number): void {
    this.samples.push({ at: { ...at }, t });
    while (this.samples.length > 2 && t - this.samples[1]!.t > FLING_WINDOW) this.samples.shift();
  }

  /** Coast at the release speed unless the pointer came to rest before time `t`. */
  release(t: number): void {
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    this.samples = [];
    this.velocity = { x: 0, y: 0 };
    if (!first || !last || last.t <= first.t || t - last.t > FLING_REST) return;
    const dt = last.t - first.t;
    const v = { x: (last.at.x - first.at.x) / dt, y: (last.at.y - first.at.y) / dt };
    const speed = Math.hypot(v.x, v.y);
    if (speed < FLING_MIN) return;
    const cap = Math.min(1, FLING_MAX / speed);
    this.velocity = { x: v.x * cap, y: v.y * cap };
  }

  /** Stop coasting and forget the tracked movement (another press began, or the view was reset). */
  stop(): void {
    this.samples = [];
    this.velocity = { x: 0, y: 0 };
  }

  /** Stop coasting along one axis (the map reached its edge there). */
  stopAxis(axis: 'x' | 'y'): void {
    this.velocity = { ...this.velocity, [axis]: 0 };
  }

  /** How far (CSS px) the map coasts over the next `dt` seconds; the speed then decays. */
  step(dt: number): Vec2 {
    const keep = Math.exp(-dt / FLING_DECAY);
    // Distance covered while decaying exponentially over dt.
    const travel = FLING_DECAY * (1 - keep);
    const move = { x: this.velocity.x * travel, y: this.velocity.y * travel };
    this.velocity = { x: this.velocity.x * keep, y: this.velocity.y * keep };
    if (Math.hypot(this.velocity.x, this.velocity.y) < FLING_MIN) this.velocity = { x: 0, y: 0 };
    return move;
  }
}
