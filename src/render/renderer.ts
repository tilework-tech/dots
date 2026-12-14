import type { BombardmentView } from '../core/simulation';
/**
 * The frame renderer: draws a read-only snapshot of the simulation (obstacles,
 * capture arenas, and live dots) onto a 2D drawing surface. It never mutates the
 * core — it only reads `Simulation`'s public arrays. To keep it testable without
 * a browser and free of DOM types, it draws through the minimal {@link Canvas2D}
 * structural interface (a real `CanvasRenderingContext2D` is narrowed to it with a
 * single cast at the app boundary), and it
 * projects every shape to device pixels via the {@link Camera} rather than
 * relying on any canvas transform state.
 */

import type { MapScenery } from '../core/map';
import type { CapturePoint } from '../core/capture';
import type { VillageState } from '../core/villages';
import { VILLAGE_DEFAULTS } from '../core/villages';
import type { Dot } from '../core/dot';
import type { Ground, Region } from '../core/entities';
import type { Flag } from '../core/flag';
import { PROCEDURAL_ID_PREFIX } from '../core/procedural/generate';
import type { Obstacle } from '../core/obstacle';
import { footprintBlocksPoint, footprintBoundingRadius } from '../core/footprint';
import { FLANK } from '../core/cohesion';
import { drawnBends } from '../core/stroke';
import type { AttackIntent } from '../ai/index';
import type { Vec2 } from '../core/vec2';
import { hash01, inkRgba, markSeed, sketchArrowhead, sketchCross, sketchHatch, sketchRing, sketchStroke, wobble } from './pencil';
import type { RectFootprint } from '../core/footprint';
import type { SideId } from '../core/matchdef';
import { payloadPosition, type Payload } from '../core/payload';
import { worldLengthToScreen, worldToScreen, worldToScreenInto } from './camera';
import type { Camera, Viewport } from './camera';
import { arenaFill, COLORS, healthShade, ownerColor, rgbaStyle, sideRgb, teamColor } from './colors';
import type { FogField } from './fog';
import { BOAT_LENGTH, CAR_LENGTH, trainCars } from './trains';
import type { TrainCar } from './trains';
import { missionFeedback } from './hud-model';
import type { MissionFeedbackSource } from './hud-model';

/** The subset of `CanvasRenderingContext2D` the renderer uses. */
export interface Canvas2D {
  font?: string;
  textAlign?: string;
  textBaseline?: string;
  fillText?(text: string, x: number, y: number): void;
  measureText?(text: string): { width: number };
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  fillRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  fill(): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
}

/** The read-only simulation state a frame draws (mirrors `Simulation`'s arrays). */
export interface RenderState extends MissionFeedbackSource {
  /** Match clock synchronizes disruption pulses and freezes them while paused. */
  getElapsed?(): number;
  /** Ticks a ruleset timer has run; timetabled trains are drawn from it (none without it). */
  getTimerRun?(timerId: string): number;
  scenery?: readonly MapScenery[];
  dots: readonly Dot[];
  capturePoints: readonly CapturePoint[];
  obstacles: readonly Obstacle[];
  regions?: readonly Region[];
  /** Villages; none drawn when absent. */
  villages?: readonly VillageState[];
}

/** The existing public-region pass supplies a surface above the separate fog layer. */
const missionFrames = new WeakMap<readonly Region[], { state: RenderState; viewport: Viewport; pixelRatio: number }>();

/** Optional browser-owned raster painter. False retains the geometric fallback. */
export interface FieldArt {
  ground(cam: Camera, state: RenderState): void;
  obstacle(obstacle: Obstacle, cam: Camera): boolean;
  dot(dot: Dot, cam: Camera): boolean;
  scenery?(scenery: Extract<MapScenery, { kind: 'bridge' | 'cottage' }>, cam: Camera): boolean;
}

const TWO_PI = Math.PI * 2;
/** A scratch screen point for per-dot loops (projected into, never kept). */
const at = { x: 0, y: 0 };

/**
 * Groups of dots keyed by side and a number, in order of each group's first member,
 * reused frame to frame so grouping a battle allocates nothing once it has warmed up.
 */
class DotGroups {
  /** The live groups, in first-appearance order; `count` of them are in use. */
  readonly groups: { side: SideId; members: Dot[] }[] = [];
  count = 0;
  /** Per side, by key: the group's slot, valid only while its stamp is the current `generation`. */
  private readonly index = new Map<SideId, { slot: number[]; stamp: number[] }>();
  private generation = 0;

  clear(): void {
    for (let i = 0; i < this.count; i++) this.groups[i]!.members.length = 0;
    this.count = 0;
    this.generation++;
  }

  add(side: SideId, key: number, dot: Dot): void {
    let bySide = this.index.get(side);
    if (bySide === undefined) this.index.set(side, bySide = { slot: [], stamp: [] });
    let slot: number;
    if (bySide.stamp[key] === this.generation) slot = bySide.slot[key]!;
    else {
      slot = this.count++;
      bySide.slot[key] = slot;
      bySide.stamp[key] = this.generation;
      const group = this.groups[slot] ?? (this.groups[slot] = { side, members: [] });
      group.side = side;
    }
    this.groups[slot]!.members.push(dot);
  }
}
/** Width of a capture point's ownership ring, in pixels; a placeholder dial. */
const ARENA_RING_WIDTH = 2;
/** Stroke width of a civilian's hollow outline mark, in pixels; a placeholder dial. */
const CIVILIAN_RING_WIDTH = 1.5;

/**
 * Civilian roles carry no vehicle subtype. Known authored maps give each side's
 * civilians one identity; custom maps and people default to their person marker.
 * This presentation lookup never writes to dots or the replay definition.
 */
function civilianVehicle(mapId: string | undefined, dot: Dot): 'ram' | 'wagon' | null {
  if (dot.wounded === true) return null;
  if ((mapId === 'castle' && dot.side === 'B') || (mapId === 'hillfort' && dot.side === 'A')) return 'ram';
  if (mapId === 'bracken' && dot.side === 'B') return 'wagon';
  return null;
}

/** Screen-sized wheeled silhouette; its footprint never changes contact or selection. */
export function drawVehicle(ctx: Canvas2D, x: number, y: number, halfWidth: number, halfHeight: number, color: string, pixelRatio: number, kind: 'ram' | 'wagon' = 'wagon'): void {
  ctx.fillStyle = color;
  ctx.strokeStyle = COLORS.hudText;
  ctx.lineWidth = pixelRatio;
  ctx.beginPath();
  ctx.moveTo(x - halfWidth, y - halfHeight);
  ctx.lineTo(x + halfWidth, y - halfHeight);
  ctx.lineTo(x + halfWidth, y + halfHeight);
  ctx.lineTo(x - halfWidth, y + halfHeight);
  ctx.lineTo(x - halfWidth, y - halfHeight);
  ctx.fill();
  ctx.stroke();
  if (kind === 'ram') {
    ctx.beginPath();
    ctx.moveTo(x - halfWidth - 2 * pixelRatio, y);
    ctx.lineTo(x + halfWidth + 3 * pixelRatio, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + halfWidth + 3 * pixelRatio, y - halfHeight);
    ctx.lineTo(x + halfWidth + 3 * pixelRatio, y + halfHeight);
    ctx.stroke();
  }
  // Paper crossbar and four dark wheels distinguish a vehicle from a combat dot.
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(x - halfWidth * 0.6, y - pixelRatio * 0.5, halfWidth * 1.2, pixelRatio);
  for (const end of [-1, 1]) for (const side of [-1, 1]) {
    fillCircle(ctx, x + end * halfWidth * 0.6, y + side * halfHeight, Math.max(pixelRatio, halfHeight * 0.28), COLORS.hudText);
  }
}

/** Smallest on-screen radius of an escorted VIP's mark, in CSS pixels: 12 px across at the whole-map fit. */
const VIP_RADIUS_PX = 6;

/**
 * An escorted VIP (a civilian with a bodyguard `shield`): a solid side-coloured disc with
 * a dark rim and a paper centre, so the one person a mission hangs on reads at fit zoom.
 * Draw-only; the dot's body, contact and selection keep their true size.
 */
function drawVip(ctx: Canvas2D, x: number, y: number, radius: number, color: string, pixelRatio: number): void {
  fillCircle(ctx, x, y, radius, color);
  strokeCircle(ctx, x, y, radius, COLORS.hudText, pixelRatio);
  fillCircle(ctx, x, y, radius * 0.35, COLORS.background);
}

function fillCircle(ctx: Canvas2D, x: number, y: number, radius: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TWO_PI);
  ctx.fill();
}

function strokeBox(ctx: Canvas2D, x: number, y: number, halfW: number, halfH: number, color: string, width: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x - halfW, y - halfH);
  ctx.lineTo(x + halfW, y - halfH);
  ctx.lineTo(x + halfW, y + halfH);
  ctx.lineTo(x - halfW, y + halfH);
  ctx.lineTo(x - halfW, y - halfH);
  ctx.stroke();
}

function strokeCircle(
  ctx: Canvas2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  width: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TWO_PI);
  ctx.stroke();
}

/**
 * Fill an oriented rectangular footprint as a solid polygon. The four corners are
 * built in world space from the footprint's `axis` and its left perpendicular,
 * then each is projected through the camera — so the rect follows a flipped camera
 * without relying on any canvas transform (the `Canvas2D` interface exposes none).
 */
function fillOrientedRect(
  ctx: Canvas2D,
  center: { x: number; y: number },
  fp: RectFootprint,
  cam: Camera,
  color: string,
): void {
  const ax = fp.axis;
  const px = -ax.y; // left perpendicular of the axis
  const py = ax.x;
  const hw = fp.halfWidth;
  const hh = fp.halfHeight;
  const corners = [
    { x: center.x + ax.x * hw + px * hh, y: center.y + ax.y * hw + py * hh },
    { x: center.x + ax.x * hw - px * hh, y: center.y + ax.y * hw - py * hh },
    { x: center.x - ax.x * hw - px * hh, y: center.y - ax.y * hw - py * hh },
    { x: center.x - ax.x * hw + px * hh, y: center.y - ax.y * hw + py * hh },
  ];
  ctx.fillStyle = color;
  ctx.beginPath();
  const s0 = worldToScreen(cam, corners[0]!);
  ctx.moveTo(s0.x, s0.y);
  for (let i = 1; i < corners.length; i++) {
    const s = worldToScreen(cam, corners[i]!);
    ctx.lineTo(s.x, s.y);
  }
  ctx.fill(); // an open subpath is implicitly closed when filled
}

/** Architectural caps share one surface across adjoining wall footprints. */
function renderStoneWalls(ctx: Canvas2D, obstacles: readonly Obstacle[], cam: Camera): void {
  const walls = obstacles.filter(o => !o.inactive && o.appearance === 'stone-wall');
  if (!walls.length) return;
  ctx.beginPath();
  for (const wall of walls) {
    const fp = wall.footprint;
    if (fp.kind === 'circle') {
      const p = worldToScreen(cam, wall.pos);
      const r = worldLengthToScreen(cam, fp.radius);
      ctx.moveTo(p.x + r, p.y);
      ctx.arc(p.x, p.y, r, 0, TWO_PI);
    } else {
      // Match the positive winding of circular subpaths for a nonzero union.
      for (const [i, [u, v]] of ([[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]] as const).entries()) {
        const p = worldToScreen(cam, {
          x: wall.pos.x + fp.axis.x * u * fp.halfWidth - fp.axis.y * v * fp.halfHeight,
          y: wall.pos.y + fp.axis.y * u * fp.halfWidth + fp.axis.x * v * fp.halfHeight,
        });
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.strokeStyle = '#8e8678';
  ctx.lineWidth = Math.max(0.65, worldLengthToScreen(cam, 0.32));
  ctx.stroke();
  // Opaque stone covers interior overlap contours, retaining exposed edges.
  ctx.fillStyle = '#ded7ca';
  ctx.fill();

  ctx.strokeStyle = '#a79d8d';
  ctx.lineWidth = Math.max(0.5, worldLengthToScreen(cam, 0.12));
  ctx.beginPath();
  for (const wall of walls) {
    const fp = wall.footprint;
    if (fp.kind !== 'rect') continue;
    const axis = fp.halfWidth >= fp.halfHeight ? fp.axis : { x: -fp.axis.y, y: fp.axis.x };
    const halfLong = Math.max(fp.halfWidth, fp.halfHeight);
    const halfShort = Math.min(fp.halfWidth, fp.halfHeight);
    const slabs = Math.ceil(halfLong * 2 / 6);
    for (let i = 1; i < slabs; i++) {
      const u = -halfLong + i * halfLong * 2 / slabs;
      for (const v of [-halfShort, halfShort]) {
        const p = worldToScreen(cam, {
          x: wall.pos.x + axis.x * u - axis.y * v,
          y: wall.pos.y + axis.y * u + axis.x * v,
        });
        if (v === -halfShort) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.stroke();
}

/**
 * Field works: the banks share one earthen surface, ringed in pencil, and each bank's
 * slopes are hachured on both sides, short strokes running down and away from its crest.
 */
function renderEarthworks(ctx: Canvas2D, obstacles: readonly Obstacle[], cam: Camera): void {
  const banks = obstacles.filter(o => !o.inactive && o.appearance === 'earthwork');
  if (!banks.length) return;
  ctx.beginPath();
  for (const bank of banks) {
    const fp = bank.footprint;
    if (fp.kind === 'circle') {
      const p = worldToScreen(cam, bank.pos);
      const r = worldLengthToScreen(cam, fp.radius);
      ctx.moveTo(p.x + r, p.y);
      ctx.arc(p.x, p.y, r, 0, TWO_PI);
    } else {
      for (const [i, [u, v]] of ([[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]] as const).entries()) {
        const p = worldToScreen(cam, {
          x: bank.pos.x + fp.axis.x * u * fp.halfWidth - fp.axis.y * v * fp.halfHeight,
          y: bank.pos.y + fp.axis.y * u * fp.halfWidth + fp.axis.x * v * fp.halfHeight,
        });
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
  }
  ctx.strokeStyle = '#8f7d5c';
  ctx.lineWidth = Math.max(0.65, worldLengthToScreen(cam, 0.3));
  ctx.stroke();
  ctx.fillStyle = '#d9ccaf';
  ctx.fill();

  ctx.strokeStyle = '#a3916d';
  ctx.lineWidth = Math.max(0.5, worldLengthToScreen(cam, 0.14));
  ctx.beginPath();
  for (const bank of banks) {
    const fp = bank.footprint;
    if (fp.kind !== 'rect') continue;
    const axis = fp.halfWidth >= fp.halfHeight ? fp.axis : { x: -fp.axis.y, y: fp.axis.x };
    const halfLong = Math.max(fp.halfWidth, fp.halfHeight);
    const halfShort = Math.min(fp.halfWidth, fp.halfHeight);
    const ticks = Math.max(2, Math.round(halfLong * 2 / 1.4));
    for (let i = 0; i < ticks; i++) {
      const u = -halfLong + (i + 0.5) * halfLong * 2 / ticks;
      // Long and short strokes alternate, as a draughtsman hachures a slope.
      const fall = i % 2 === 0 ? 1.6 : 1;
      for (const side of [-1, 1]) {
        for (const v of [side * halfShort, side * (halfShort + fall)]) {
          const p = worldToScreen(cam, { x: bank.pos.x + axis.x * u - axis.y * v, y: bank.pos.y + axis.y * u + axis.x * v });
          if (Math.abs(v) === halfShort) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
      }
    }
  }
  ctx.stroke();
}

/** Rails join aligned freight cars into sidings, with sleepers and visible end stops. */
function renderFreightRails(ctx: Canvas2D, obstacles: readonly Obstacle[], cam: Camera): void {
  const wagons = obstacles.filter(o => o.appearance === 'freight-wagon' && o.footprint.kind === 'rect');
  const drawn = new Set<string>();
  for (const wagon of wagons) {
    if (drawn.has(wagon.id) || wagon.footprint.kind !== 'rect') continue;
    const axis = wagon.footprint.axis;
    const group = wagons.filter(o => o.footprint.kind === 'rect'
      && Math.abs(o.footprint.axis.x * axis.y - o.footprint.axis.y * axis.x) < 0.001
      && Math.abs((o.pos.x - wagon.pos.x) * axis.y - (o.pos.y - wagon.pos.y) * axis.x) < 0.1
      && Math.hypot(o.pos.x - wagon.pos.x, o.pos.y - wagon.pos.y) < 80);
    let lo = Infinity, hi = -Infinity;
    for (const o of group) {
      if (o.footprint.kind !== 'rect') continue;
      drawn.add(o.id);
      const u = (o.pos.x - wagon.pos.x) * axis.x + (o.pos.y - wagon.pos.y) * axis.y;
      lo = Math.min(lo, u - o.footprint.halfWidth - 5);
      hi = Math.max(hi, u + o.footprint.halfWidth + 5);
    }
    const at = (u: number, v: number) => worldToScreen(cam, { x: wagon.pos.x + axis.x * u - axis.y * v, y: wagon.pos.y + axis.y * u + axis.x * v });
    ctx.strokeStyle = '#777269';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let u = lo; u <= hi; u += 2) {
      const a = at(u, -1.8), b = at(u, 1.8);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    for (const v of [-1.2, 1.2]) {
      const a = at(lo, v), b = at(hi, v);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
    }
    ctx.stroke();
  }
}

function offscreen(p: Vec2, margin: number, viewport: Viewport): boolean {
  return p.x < -margin || p.y < -margin || p.x > viewport.width + margin || p.y > viewport.height + margin;
}

/**
 * Draw the field's static ground: background, terrain, scenery, walls, buildings,
 * obstacles and structures — everything under the trains, capture arenas and dots.
 * It changes only when the camera, the obstacles switched on, the scenery or the
 * loaded artwork do, so the app can keep it in a layer (see `GroundCache`).
 */
export function renderGround(
  ctx: Canvas2D,
  state: RenderState,
  cam: Camera,
  viewport: Viewport,
  art?: FieldArt,
): void {
  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  art?.ground(cam, state);
  renderMapScenery(ctx, state.scenery ?? [], cam);
  if (!state.scenery?.some(s => s.kind === 'rail')) renderFreightRails(ctx, state.obstacles, cam);
  renderStoneWalls(ctx, state.obstacles, cam);
  renderEarthworks(ctx, state.obstacles, cam);
  renderArchitecture(ctx, state.obstacles, cam);

  for (const obstacle of state.obstacles) {
    if (obstacle.inactive || obstacle.appearance === 'stone-wall' || obstacle.appearance === 'earthwork' || ARCHITECTURE.has(obstacle.appearance ?? '')) continue;
    // Allow for the ink and foliage extending past the blocking footprint.
    const margin = footprintBoundingRadius(obstacle.footprint) * cam.scale * 3 + 8;
    if (offscreen(worldToScreenInto(cam, obstacle.pos, at), margin, viewport) || art?.obstacle(obstacle, cam)) {
      continue;
    }
    const fp = obstacle.footprint;
    if (fp.kind === 'circle') {
      const p = worldToScreen(cam, obstacle.pos);
      fillCircle(ctx, p.x, p.y, worldLengthToScreen(cam, fp.radius), COLORS.obstacle);
    } else {
      fillOrientedRect(ctx, obstacle.pos, fp, cam, COLORS.obstacle);
    }
  }

  renderStructures(ctx, state.scenery ?? [], state.obstacles, cam, art);
}

/**
 * Draw one frame: the ground (see {@link renderGround}), then trains, capture arenas,
 * and dots. `ground`, when given, puts the ground down in its place (from a cached
 * layer); without it the ground is drawn here. When a {@link FogField} is given, an
 * enemy dot the local player cannot currently see
 * is culled (own dots always draw); the dark overlay itself is drawn separately
 * by {@link renderFog} so it can sit above the dots but below the fixed HUD.
 * `underUnits`, when given, draws on the field above the capture arenas and below the
 * dots (battle stains, see `effects.ts`).
 */
export function renderFrame(
  ctx: Canvas2D,
  state: RenderState,
  cam: Camera,
  viewport: Viewport,
  fog?: FogField,
  art?: FieldArt,
  ground?: (cam: Camera) => void,
  underUnits?: (cam: Camera) => void,
  pixelRatio = 1,
  mapId?: string,
): void {
  if (ground) ground(cam);
  else renderGround(ctx, state, cam, viewport, art);

  if (state.getTimerRun !== undefined) renderTrains(ctx, state.scenery ?? [], state.getTimerRun.bind(state), cam);

  for (const point of state.capturePoints) {
    const p = worldToScreen(cam, point.pos);
    const radius = worldLengthToScreen(cam, point.radius);
    if (!state.scenery?.length || point.captureProgress > 0) {
      fillCircle(ctx, p.x, p.y, radius, arenaFill(point.owner, point.capturingSide, point.captureProgress));
    }
    strokeCircle(ctx, p.x, p.y, radius, ownerColor(point.owner), state.scenery?.length ? 1 : ARENA_RING_WIDTH);
  }
  if (state.villages !== undefined && state.villages.length > 0) renderVillages(ctx, state.villages, cam, pixelRatio, (v) => !villageAboveFog(fog, v));
  underUnits?.(cam);

  // One shared, slow pulse avoids independent flickering across tiny units.
  const pulse = 0.5 - 0.5 * Math.cos(TWO_PI * (state.getElapsed?.() ?? 0) / 1.8);
  const minRadius = MIN_DOT_PX * pixelRatio;
  const clip = mapId?.startsWith(PROCEDURAL_ID_PREFIX) ? viewport : undefined;
  renderHalos(ctx, state.dots, cam, clip, pixelRatio, fog);
  for (const dot of state.dots) {
    if (fog !== undefined && !fog.shouldRender(dot)) continue;
    const p = worldToScreenInto(cam, dot.pos, at);
    const health = dot.maxHp > 0 ? dot.hp / dot.maxHp : 1;
    const trueRadius = worldLengthToScreen(cam, dot.radius);
    const radius = Math.max(trueRadius, minRadius);
    if (clip && offscreen(p, radius * 3 + 12 * pixelRatio, clip)) continue;
    if (dot.wild === true) {
      // Game is a solid ochre mark with a dark rim, a touch larger than its body so it
      // reads against the woods: no side tint, no raster soldier art.
      fillCircle(ctx, p.x, p.y, radius * WILD_DRAW_SCALE, COLORS.wild);
      strokeCircle(ctx, p.x, p.y, radius * WILD_DRAW_SCALE, COLORS.hudText, 1);
    } else if (dot.role === 'civilian') {
      const vehicle = civilianVehicle(mapId, dot);
      if (vehicle !== null) {
        drawVehicle(ctx, p.x, p.y, Math.max(radius * 1.6, 6 * pixelRatio), Math.max(radius, 3 * pixelRatio), healthShade(dot.side, health), pixelRatio, vehicle);
      } else if (dot.shield !== undefined && dot.wounded !== true) {
        drawVip(ctx, p.x, p.y, Math.max(radius, VIP_RADIUS_PX * pixelRatio), healthShade(dot.side, health), pixelRatio);
      } else {
        strokeCircle(ctx, p.x, p.y, radius, healthShade(dot.side, health), CIVILIAN_RING_WIDTH * pixelRatio);
      }
    } else {
      // Raster counters carry no detail below the minimum size; a flat disc reads better.
      const painted = trueRadius >= minRadius && art?.dot(dot, cam);
      if (!painted) fillCircle(ctx, p.x, p.y, radius, healthShade(dot.side, health));
    }
    const loss = Math.max(0, Math.min(1, dot.cohesionLoss ?? 0));
    const alpha = 0.55 * Math.sqrt(loss) * pulse;
    // Civilians stay a clean hollow mark — the cohesion glow would fill the ring
    // into a solid disc, so it is never drawn over a non-combatant.
    if (dot.role !== 'civilian' && alpha > 0.005) {
      fillCircle(ctx, p.x, p.y, radius, `rgba(255, 236, 170, ${alpha})`);
    }
  }
  if (fog !== undefined) renderArrivalDust(ctx, state.dots, cam, fog, pixelRatio);
  renderFormationBorders(ctx, state, cam, viewport, fog);
  if (state.regions !== undefined) missionFrames.set(state.regions, { state, viewport, pixelRatio });
  if (fog === undefined) renderMissionFeedback(ctx, state, cam, viewport, pixelRatio);
}

/** How far beyond the edge an arriving dot raises dust at it (world units), the puff's radius (world units) and opacity. */
const DUST_REACH = 10;
const DUST_RADIUS = 2.6;
const DUST_ALPHA = 0.16;
const dustAt = { x: 0, y: 0 };

/**
 * Dust on the map edge where a column is coming onto the field: a faint puff at the
 * edge point beside each dot still beyond it, drawn only where a dot standing there
 * would be drawn (so the fog never gives an enemy's way in away).
 */
function renderArrivalDust(ctx: Canvas2D, dots: readonly Dot[], cam: Camera, fog: FogField, pixelRatio: number): void {
  const { width, height } = fog.bounds;
  let any = false;
  for (const dot of dots) {
    if (fog.onField(dot.pos)) continue;
    const cx = Math.max(0, Math.min(width, dot.pos.x));
    const cy = Math.max(0, Math.min(height, dot.pos.y));
    if (Math.hypot(dot.pos.x - cx, dot.pos.y - cy) > DUST_REACH) continue;
    if (!fog.shouldRender({ ...dot, pos: { x: cx, y: cy } })) continue;
    if (!any) { ctx.beginPath(); any = true; }
    const p = worldToScreenInto(cam, { x: cx, y: cy }, dustAt);
    const r = Math.max(worldLengthToScreen(cam, DUST_RADIUS), 3 * pixelRatio);
    ctx.moveTo(p.x + r, p.y);
    ctx.arc(p.x, p.y, r, 0, TWO_PI);
  }
  if (!any) return;
  ctx.fillStyle = `rgba(196, 172, 128, ${DUST_ALPHA})`;
  ctx.fill();
}

/** Smallest on-screen radius of a unit, in CSS pixels; at whole-map zoom a dot is otherwise 1–2 px. */
const MIN_DOT_PX = 2;
/** Units drawn smaller than this (CSS px) get a halo; its extra radius (CSS px) and opacity. */
const HALO_BELOW_PX = 4;
const HALO_PX = 1.8;
const HALO_ALPHA = 0.3;

/**
 * A soft disc of each side's colour under its small soldiers, one path per side, so at
 * whole-map zoom red and blue read as two coloured masses rather than one speckled blob.
 * Wild animals and civilians keep their own looks and get none.
 */
const haloSides: SideId[] = [];
const haloStyles = new Map<SideId, string>();
function renderHalos(ctx: Canvas2D, dots: readonly Dot[], cam: Camera, clip: Viewport | undefined, pixelRatio: number, fog?: FogField): void {
  const sides = haloSides;
  sides.length = 0;
  for (const d of dots) if (!sides.includes(d.side)) sides.push(d.side);
  sides.sort();
  for (const side of sides) {
    let any = false;
    for (const dot of dots) {
      if (dot.side !== side || dot.wild === true || dot.role === 'civilian') continue;
      const trueRadius = worldLengthToScreen(cam, dot.radius);
      if (trueRadius >= HALO_BELOW_PX * pixelRatio) continue;
      if (fog !== undefined && !fog.shouldRender(dot)) continue;
      const p = worldToScreenInto(cam, dot.pos, at);
      const hr = Math.max(trueRadius, MIN_DOT_PX * pixelRatio) + HALO_PX * pixelRatio;
      if (clip && offscreen(p, hr + 1, clip)) continue;
      if (!any) { ctx.beginPath(); any = true; }
      ctx.moveTo(p.x + hr, p.y);
      ctx.arc(p.x, p.y, hr, 0, TWO_PI);
    }
    if (!any) continue;
    let style = haloStyles.get(side);
    if (style === undefined) haloStyles.set(side, style = `rgba(${sideRgb(side)}, ${HALO_ALPHA})`);
    ctx.fillStyle = style;
    ctx.fill();
  }
}

/** How much larger than its body a wild animal is drawn, so it reads at map zoom. */
const WILD_DRAW_SCALE = 1.4;

type OutlinePoint = { x: number; y: number };
/** Outline scratch: a pool of points, the sorted points in use, and the two hull halves. */
const outlinePool: OutlinePoint[] = [];
const outlinePoints: OutlinePoint[] = [];
const hullLower: OutlinePoint[] = [];
const hullUpper: OutlinePoint[] = [];
const outlineStyles = new Map<SideId, string>();

function outlinePoint(i: number, x: number, y: number): OutlinePoint {
  const p = outlinePool[i] ?? (outlinePool[i] = { x: 0, y: 0 });
  p.x = x; p.y = y;
  return p;
}

/** Whether `a` sorts after `b`: by x, then y. */
function after(a: OutlinePoint, b: OutlinePoint): boolean {
  return a.x > b.x || (a.x === b.x && a.y > b.y);
}

/**
 * Sort points by x then y, in place: a heapsort, because `Array.prototype.sort` takes a
 * scratch buffer and boxes every comparison's result, and outlines sort every frame.
 * Points that tie are at the same spot, so their order cannot change the outline.
 */
function sortByScreenPosition(points: OutlinePoint[]): void {
  const n = points.length;
  for (let i = (n >> 1) - 1; i >= 0; i--) siftDown(points, i, n);
  for (let end = n - 1; end > 0; end--) {
    const t = points[0]!; points[0] = points[end]!; points[end] = t;
    siftDown(points, 0, end);
  }
}

/** Restore the max-heap below `start` within `points[0..end)`. */
function siftDown(points: OutlinePoint[], start: number, end: number): void {
  let root = start;
  for (;;) {
    let child = 2 * root + 1;
    if (child >= end) return;
    if (child + 1 < end && after(points[child + 1]!, points[child]!)) child++;
    if (!after(points[child]!, points[root]!)) return;
    const t = points[root]!; points[root] = points[child]!; points[child] = t;
    root = child;
  }
}

function cross(a: OutlinePoint, b: OutlinePoint, c: OutlinePoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * One half of the monotone-chain hull over `points[from]`, stepping by `step`, into
 * `out`; returns how many of `out` it holds, the half's last point dropped.
 */
function hullHalf(points: readonly OutlinePoint[], from: number, step: number, out: OutlinePoint[]): number {
  let n = 0;
  for (let i = from; i >= 0 && i < points.length; i += step) {
    const p = points[i]!;
    while (n > 1 && cross(out[n - 2]!, out[n - 1]!, p) <= 0) n--;
    out[n++] = p;
  }
  return Math.max(0, n - 1);
}

/** Quiet, persistent formation perimeter; disruption is shown on the units. */
function formationOutline(ctx: Canvas2D, dots: readonly Dot[], cam: Camera): void {
  const points = outlinePoints;
  points.length = 0;
  let k = 0;
  for (const dot of dots) {
    const p = worldToScreenInto(cam, dot.pos, at);
    const r = worldLengthToScreen(cam, dot.radius) + 3;
    points.push(outlinePoint(k++, p.x - r, p.y), outlinePoint(k++, p.x, p.y - r),
      outlinePoint(k++, p.x + r, p.y), outlinePoint(k++, p.x, p.y + r));
  }
  sortByScreenPosition(points);
  const lower = hullHalf(points, 0, 1, hullLower);
  const upper = hullHalf(points, points.length - 1, -1, hullUpper);
  if (lower + upper === 0) return;
  const side = dots[0]!.side;
  let style = outlineStyles.get(side);
  if (style === undefined) {
    const color = teamColor(side);
    const rgb = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    outlineStyles.set(side, style = `rgba(${rgb.join(', ')}, 0.28)`);
  }
  ctx.strokeStyle = style;
  ctx.lineWidth = 1;
  ctx.setLineDash(NO_DASH);
  ctx.beginPath();
  const first = lower > 0 ? hullLower[0]! : hullUpper[0]!;
  ctx.moveTo(first.x, first.y);
  for (let i = lower > 0 ? 1 : 0; i < lower; i++) ctx.lineTo(hullLower[i]!.x, hullLower[i]!.y);
  for (let i = lower > 0 ? 0 : 1; i < upper; i++) ctx.lineTo(hullUpper[i]!.x, hullUpper[i]!.y);
  ctx.lineTo(first.x, first.y);
  ctx.stroke();
}

const formations = new DotGroups();

/** Draw all visible formations, using exactly the combat grouping. */
function renderFormationBorders(
  ctx: Canvas2D, state: RenderState, cam: Camera, viewport: Viewport, fog?: FogField,
): void {
  formations.clear();
  for (const dot of state.dots) {
    if (fog && !fog.shouldRender(dot)) continue;
    const p = worldToScreenInto(cam, dot.pos, at);
    if (p.x < 0 || p.y < 0 || p.x > viewport.width || p.y > viewport.height) continue;
    formations.add(dot.side, dot.cohesionGroupId ?? dot.id, dot);
  }
  for (let i = 0; i < formations.count; i++) {
    const members = formations.groups[i]!.members;
    // Single stragglers stay dots, avoiding the visual noise of per-dot rings.
    if (members.length < 2) continue;
    formationOutline(ctx, members, cam);
  }
  formations.clear();
}

/** The fog overlay's paper-gray, as RGB bytes. */
const FOG_FILL_RGB = [211, 208, 199] as const;
/**
 * Opacity of the shroud over ground out of sight (0..1); a currently-seen cell fades
 * from this value at the rim to 0 at the center.
 */
export const FOG_SHROUD_ALPHA = 0.55;
/** The fill over ground never seen under dark fog (procedural maps): a darker graphite wash. */
export const FOG_UNSEEN_RGB = [150, 146, 138] as const;
/** Below this opacity a cell is treated as clear. */
const FOG_MIN_ALPHA = 0.01;

/** An axis-aligned rectangle: image pixels for a fog image's source, screen pixels for its destination. */
export interface FogRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the fog overlay is drawn: one image of `cols × rows` RGBA pixels (row-major,
 * not premultiplied), already oriented the way the camera shows the world, whose
 * `src` part is stretched over the `dest` screen rect (smoothing between pixels is
 * allowed, and gives the rim its softness). The pixels are only valid during the call.
 */
export interface FogImageSurface {
  drawFog(pixels: Uint8ClampedArray, cols: number, rows: number, src: FogRect, dest: FogRect): void;
}

/** The fog image's pixels, reused frame to frame (reallocated only when the grid size changes). */
let fogPixels = new Uint8ClampedArray(0);
let fogWords = new Uint32Array(0);
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** An RGBA pixel as one 32-bit word in the platform's byte order. */
function rgbaWord(rgb: readonly [number, number, number], alpha: number): number {
  return (LITTLE_ENDIAN
    ? rgb[0] | (rgb[1] << 8) | (rgb[2] << 16) | (alpha << 24)
    : (rgb[0] << 24) | (rgb[1] << 16) | (rgb[2] << 8) | alpha) >>> 0;
}

/**
 * Draw the fog-of-war overlay over a frame in paper-gray at a per-cell opacity:
 * a light veil over ground out of sight, and a soft gradient at the vision rim (the
 * veil fading to clear as current visibility rises to 1 at a source). Capture points
 * stay fully visible (the public objective), so cells over a point are never fogged. The whole grid goes to the surface as one image, one
 * pixel per cell, laid out the way the camera shows the world (turned half round
 * for the team-B flipped camera) and stretched over the world's screen rect, so
 * the cost of a frame does not grow with the number of cells drawn.
 */
export function renderFog(
  surface: FogImageSurface,
  fog: FogField,
  capturePoints: readonly CapturePoint[],
  cam: Camera,
  landmarks: readonly { pos: { x: number; y: number }; radius: number }[] = [],
): void {
  const { cols, rows, cellSize } = fog;
  const rects = fogImageRects(cam, cols, rows, cellSize);
  if (rects === null) return;

  if (fogPixels.length !== cols * rows * 4) {
    fogPixels = new Uint8ClampedArray(cols * rows * 4);
    fogWords = new Uint32Array(fogPixels.buffer);
  }
  const pixels = fogPixels;
  const words = fogWords;
  const visibility = fog.visibilityCells;
  const explored = fog.exploredCells;
  const pixelOf = (col: number, row: number) =>
    ((cam.flip ? rows - 1 - row : row) * cols + (cam.flip ? cols - 1 - col : col)) * 4;
  // One 32-bit write per cell. The shroud veil, which the current-visibility ramp fades
  // toward clear at a source; under dark fog, ground never seen is covered outright.
  const unseenWord = rgbaWord(FOG_UNSEEN_RGB, 255);
  const fillWord = rgbaWord(FOG_FILL_RGB, 0);
  const alphaShift = LITTLE_ENDIAN ? 24 : 0;
  for (let row = 0; row < rows; row++) {
    const out = (cam.flip ? rows - 1 - row : row) * cols;
    const cells = row * cols;
    for (let col = 0; col < cols; col++) {
      const cell = cells + col;
      const i = cam.flip ? out + cols - 1 - col : out + col;
      if (explored[cell] === 0) { words[i] = unseenWord; continue; }
      const alpha = FOG_SHROUD_ALPHA * (1 - visibility[cell]!);
      words[i] = (fillWord | ((alpha < FOG_MIN_ALPHA ? 0 : Math.round(alpha * 255)) << alphaShift)) >>> 0;
    }
  }
  // A one-cell margin past a point's arena (or a landmark: a flag's base, the cart) keeps the overlay off it;
  // on a hidden map only once the viewer's side has scouted it.
  for (const point of capturePoints) clearFogAround(point);
  for (const point of landmarks) clearFogAround(point);
  function clearFogAround(point: { pos: { x: number; y: number }; radius: number }): void {
    if (fog.dark && !fog.isDiscovered(point.pos)) return;
    const reach = point.radius + cellSize;
    const col0 = Math.max(0, Math.floor((point.pos.x - reach) / cellSize));
    const col1 = Math.min(cols - 1, Math.floor((point.pos.x + reach) / cellSize));
    const row0 = Math.max(0, Math.floor((point.pos.y - reach) / cellSize));
    const row1 = Math.min(rows - 1, Math.floor((point.pos.y + reach) / cellSize));
    for (let row = row0; row <= row1; row++) {
      const dy = (row + 0.5) * cellSize - point.pos.y;
      for (let col = col0; col <= col1; col++) {
        const dx = (col + 0.5) * cellSize - point.pos.x;
        if (dx * dx + dy * dy <= reach * reach) pixels[pixelOf(col, row) + 3] = 0;
      }
    }
  }

  surface.drawFog(pixels, cols, rows, rects.src, rects.dest);
}

/**
 * Where a fog-grid image goes: its `src` rectangle (image pixels, one per cell, laid out
 * as the camera shows the world) and its `dest` (screen pixels), or `null` when the world
 * is not on screen. The last column and row are partial cells when the world does not
 * divide evenly; only the world's share of them is drawn, so nothing lands on the letterbox.
 */
export function fogImageRects(cam: Camera, cols: number, rows: number, cellSize: number): { src: FogRect; dest: FogRect } | null {
  const a = worldToScreen(cam, { x: 0, y: 0 });
  const b = worldToScreen(cam, { x: cam.worldWidth, y: cam.worldHeight });
  const dest = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) };
  if (!(dest.width > 0 && dest.height > 0)) return null;
  const width = cam.worldWidth / cellSize;
  const height = cam.worldHeight / cellSize;
  return { dest, src: { x: cam.flip ? cols - width : 0, y: cam.flip ? rows - height : 0, width, height } };
}

/**
 * The solid mask over ground a hidden map's viewer has never scouted, laid out as
 * {@link renderFog} lays out the fog: one opaque pixel per unscouted cell and per scouted
 * cell beside one, transparent elsewhere. Drawn smoothed over the world (and cut out of
 * the layer of sites above the fog), its soft rim falls on that outermost ring of scouted
 * ground, so every point of an unscouted cell stays fully covered: no tree, building,
 * patch, objective or track there shows, where the soft fog alone lets a rim of them
 * through. The ring it gives up is beyond the units' sight (scouting reaches past it).
 */
export function unseenMaskPixels(fog: FogField, flip: boolean, out?: Uint8ClampedArray): Uint8ClampedArray {
  const { cols, rows } = fog;
  const pixels = out !== undefined && out.length === cols * rows * 4 ? out : new Uint8ClampedArray(cols * rows * 4);
  const explored = fog.exploredCells;
  for (let row = 0; row < rows; row++) {
    const outRow = (flip ? rows - 1 - row : row) * cols;
    for (let col = 0; col < cols; col++) {
      const i = (outRow + (flip ? cols - 1 - col : col)) * 4;
      let unseen = false;
      for (let dr = -1; dr <= 1 && !unseen; dr++) {
        const r = row + dr;
        if (r < 0 || r >= rows) continue;
        for (let dc = -1; dc <= 1; dc++) {
          const c = col + dc;
          if (c >= 0 && c < cols && explored[r * cols + c] === 0) { unseen = true; break; }
        }
      }
      pixels[i] = FOG_UNSEEN_RGB[0];
      pixels[i + 1] = FOG_UNSEEN_RGB[1];
      pixels[i + 2] = FOG_UNSEEN_RGB[2];
      pixels[i + 3] = unseen ? 255 : 0;
    }
  }
  return pixels;
}

/** The current grab-selection to overlay: a growing world-space ring, or nothing. */
export interface SelectionView {
  active: boolean;
  kind: 'radius' | 'all';
  center: { x: number; y: number } | null;
  radius: number;
  /**
   * Where the dots the ring takes stand, and the rest of the company they belong to, so
   * the player sees where a hold splits a block. Absent draws the ring alone.
   */
  members?: { taken: readonly Vec2[]; rest: readonly Vec2[] };
  /** The gesture's pencil seed: the ring keeps one hand-drawn shape for the whole press. */
  seed?: number;
  /** How much of the ring the pencil has drawn so far, 0..1 (default 1). */
  drawn?: number;
  /** Nearest-first and prepared groups: no ring, only a bold pencil loop round each man taken. */
  loopsOnly?: boolean;
}

/** Width of the grab ring's pencil line, in CSS pixels. */
const SELECTION_RING_WIDTH = 2.4;
/** The light hatching inside the grab ring: line spacing and width (CSS px) and its opacity. */
const SELECTION_HATCH_SPACING = 7;
const SELECTION_HATCH_WIDTH = 0.8;
const SELECTION_HATCH_ALPHA = 0.14;
/** Radius (world units) of the mark round each dot a ring takes or leaves, and its floor on screen (CSS px). */
const MEMBER_MARK_RADIUS = 1.7;
const MEMBER_MARK_MIN_PX = 3.5;
/** Opacity of the pencil loops round the dots a ring takes, and the fainter ones round the rest of their company. */
const MEMBER_TAKEN_ALPHA = 0.85;
const MEMBER_REST_ALPHA = 0.3;
/** A nearest-first grab's loop floor on screen (CSS px): bigger, so a phone shows each man as he joins. */
const NEAREST_MARK_MIN_PX = 5;

/**
 * Loop a small pencil circle of radius `r` round each screen point, all in one stroke. Each
 * loop's shape comes from its own position, so it holds still while its dot stands still.
 */
function pencilLoops(ctx: Canvas2D, points: readonly { x: number; y: number }[], r: number, ink: string, alpha: number, width: number): void {
  if (points.length === 0) return;
  ctx.strokeStyle = inkRgba(ink, alpha);
  ctx.lineWidth = width;
  ctx.beginPath();
  for (const p of points) {
    const seed = markSeed(Math.round(p.x / 4), Math.round(p.y / 4));
    const start = TWO_PI * hash01(seed, 1);
    const sweep = TWO_PI + 0.5 + 0.4 * hash01(seed, 2);
    for (let i = 0; i <= 14; i++) {
      const a = start + (sweep * i) / 14;
      const rr = r * (1 + 0.12 * wobble(seed, i * 0.5) - 0.08 * (i / 14));
      const x = p.x + Math.cos(a) * rr, y = p.y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
}

/**
 * Draw the grab-and-go selection as a pencil sketch on top of a frame: a hand-drawn loop
 * round the grab, lightly hatched inside, with a small pencil loop round each dot it takes
 * and fainter ones round the rest of their company. Only a radius selection has a ring; an
 * inactive gesture or a grab-all (the whole army is selected) draws nothing. Widths are CSS
 * pixels scaled by `pixelRatio`.
 */
export function renderSelection(ctx: Canvas2D, view: SelectionView, cam: Camera, pixelRatio = 1): void {
  if (!view.active || view.kind !== 'radius') return;
  const seed = view.seed ?? 0;
  const drawn = view.drawn ?? 1;
  if (view.loopsOnly === true) {
    const loop = Math.max(NEAREST_MARK_MIN_PX * pixelRatio, worldLengthToScreen(cam, MEMBER_MARK_RADIUS));
    const taken = (view.members?.taken ?? []).map((at) => worldToScreen(cam, at));
    // A pale paper halo under each loop keeps it readable over the men and any ground.
    pencilLoops(ctx, taken, loop, PATH_OUTLINE_INK, 0.85, 3.5 * pixelRatio);
    pencilLoops(ctx, taken, loop, COLORS.selection, 1, 1.9 * pixelRatio);
    return;
  }
  if (view.center === null) return;
  const p = worldToScreen(cam, view.center);
  const r = worldLengthToScreen(cam, view.radius);
  sketchHatch(ctx, p.x, p.y, r * 0.94, {
    ink: COLORS.selection, alpha: SELECTION_HATCH_ALPHA, width: SELECTION_HATCH_WIDTH * pixelRatio, seed,
    spacing: SELECTION_HATCH_SPACING * pixelRatio, progress: drawn,
  });
  sketchRing(ctx, p.x, p.y, r, { ink: COLORS.selection, alpha: 0.9, width: SELECTION_RING_WIDTH * pixelRatio, seed, progress: drawn, scale: pixelRatio });
  if (view.members === undefined) return;
  const mark = Math.max(MEMBER_MARK_MIN_PX * pixelRatio, worldLengthToScreen(cam, MEMBER_MARK_RADIUS));
  pencilLoops(ctx, view.members.rest.map((at) => worldToScreen(cam, at)), mark, COLORS.selection, MEMBER_REST_ALPHA, 1 * pixelRatio);
  pencilLoops(ctx, view.members.taken.map((at) => worldToScreen(cam, at)), mark, COLORS.selection, MEMBER_TAKEN_ALPHA, 1.4 * pixelRatio);
}

/** The in-progress drawn route to overlay: a world-space polyline, or nothing. */
export interface PathView {
  active: boolean;
  /**
   * Which gesture is previewing: a `radius` grab draws in the selection colour, a
   * grab-`all` (double-tap) in the grab-all colour, dashed.
   */
  kind: 'radius' | 'all';
  path: readonly { x: number; y: number }[];
  /** Where the line starts when the route is aimed off the finger (the route's real start); bends still come from `path`. */
  from?: Vec2;
  /** The gesture's pencil seed: the line keeps its hand-drawn shape as it grows. */
  seed?: number;
  /**
   * 1 (the default) while the route is being drawn; below 1 the committed route is
   * smudging out: fainter and softer, gone at 0.
   */
  fade?: number;
}

/** Width of the drawn route's pencil line, in CSS pixels. */
const PATH_WIDTH = 2.6;
/** Extra width (CSS pixels) of the pale paper halo under the route line. */
const PATH_OUTLINE = 3;
const PATH_OUTLINE_INK = '#f4f0e6';
const PATH_OUTLINE_ALPHA = 0.7;
/** Graphite dashes (on, off), in CSS pixels, for the grab-all preview. */
const GRAB_ALL_DASH = [7, 5] as const;
/** Radius, in CSS pixels, of the hatched destination mark at the route's end. */
const PATH_MARKER_RADIUS = 5.5;
/** The arrowhead pointing into the destination mark: length and half-width, CSS px. */
const PATH_ARROW_LENGTH = 9;
const PATH_ARROW_HALF = 5.5;
/** Reused per frame: the stroke's bends, and the screen points of the line. */
const pathBends: Vec2[] = [];
const pathScreen: Vec2[] = [];
const NO_DASH: number[] = [];

/**
 * Draw the in-progress grab-and-go route as a pencil line through the bends the order will
 * walk (simplified exactly as the order simplifies it, so hand jitter is dropped), over a
 * pale paper halo that keeps it readable on any ground, ending in a pencil arrowhead into a
 * small hatched circle at the destination — in the selection colour for a radius grab,
 * dashed in the grab-all colour for a double-tap grab-all. A route that is `fade`-ing out
 * smudges: fainter and broader. Widths are CSS pixels scaled by `pixelRatio`. An inactive
 * gesture, a faded-out route or a route of fewer than two points draws nothing.
 */
export function renderPath(ctx: Canvas2D, view: PathView, cam: Camera, pixelRatio = 1): void {
  const fade = view.fade ?? 1;
  if (!view.active || view.path.length < 2 || fade <= 0) return;

  const ink = view.kind === 'all' ? COLORS.grabAllPath : COLORS.selection;
  const seed = view.seed ?? 0;
  const smudge = 1 + 0.8 * (1 - fade);
  const bends = drawnBends(view.path, pathBends);
  pathScreen.length = 0;
  pathScreen.push(worldToScreen(cam, view.from ?? view.path[0]!));
  for (const bend of bends) pathScreen.push(worldToScreen(cam, bend));
  const end = worldToScreen(cam, view.path[view.path.length - 1]!);
  pathScreen.push(end);

  ctx.setLineDash(NO_DASH);
  ctx.strokeStyle = inkRgba(PATH_OUTLINE_INK, PATH_OUTLINE_ALPHA * fade);
  ctx.lineWidth = (PATH_WIDTH + PATH_OUTLINE) * pixelRatio * smudge;
  ctx.beginPath();
  ctx.moveTo(pathScreen[0]!.x, pathScreen[0]!.y);
  for (let i = 1; i < pathScreen.length; i++) ctx.lineTo(pathScreen[i]!.x, pathScreen[i]!.y);
  ctx.stroke();

  const pencil = { ink, alpha: 0.92 * fade, width: PATH_WIDTH * pixelRatio * smudge, seed, scale: pixelRatio };
  sketchStroke(ctx, pathScreen, view.kind === 'all'
    ? { ...pencil, dash: [GRAB_ALL_DASH[0] * pixelRatio, GRAB_ALL_DASH[1] * pixelRatio], overshoot: 0 }
    : { ...pencil, overshoot: 0 });

  const r = PATH_MARKER_RADIUS * pixelRatio;
  fillCircle(ctx, end.x, end.y, r + 1.5 * pixelRatio, inkRgba(PATH_OUTLINE_INK, PATH_OUTLINE_ALPHA * fade));
  sketchHatch(ctx, end.x, end.y, r, { ...pencil, alpha: 0.75 * fade, width: 1 * pixelRatio, spacing: 2 * pixelRatio });
  sketchRing(ctx, end.x, end.y, r, { ...pencil, width: 1.8 * pixelRatio, seed: seed + 101 });
  const prev = pathScreen[pathScreen.length - 2]!;
  const len = Math.hypot(end.x - prev.x, end.y - prev.y);
  if (len > r * 2) {
    const tip = { x: end.x - ((end.x - prev.x) / len) * r, y: end.y - ((end.y - prev.y) / len) * r };
    sketchArrowhead(ctx, prev, tip, PATH_ARROW_LENGTH * pixelRatio, PATH_ARROW_HALF * pixelRatio, { ...pencil, width: 2 * pixelRatio });
  }
}

/** Width of a committed dot-route line, in pixels; a placeholder dial. */
const ROUTE_WIDTH = 1;
/** Uneven graphite dashes (on, off, ...), in pixels, for a committed dot route. */
const ROUTE_DASH = [5, 3, 8, 4, 3, 3];
/** Arrowhead size at a route's end, in pixels: length back from the tip and half-width. */
const ARROW_LENGTH = 8;
const ARROW_HALF_WIDTH = 5;
/** A committed route's pencil: the route colour as graphite, a little translucent. */
const ROUTE_INK = inkRgba(COLORS.route, 0.85);
/** The hand's sway along a route (px), the distance between its sways (px), and the step it is sampled at (px). */
const ROUTE_SWAY = 0.9;
const ROUTE_SWAY_LENGTH = 26;
const ROUTE_STEP = 18;
/** At most this many wobble samples per route leg, nearest its far end; a longer leg runs on straight. */
const ROUTE_MAX_STEPS = 4;

/**
 * Add the leg `a → b` to the current path, swaying like a pencil line. The sway is keyed by
 * the distance back from `b`, so a leg that shortens as its dot walks keeps its shape, and it
 * eases to nothing at both ends so the line still meets the dot and its waypoints.
 */
function swayLeg(ctx: Canvas2D, a: { x: number; y: number }, b: { x: number; y: number }, seed: number): void {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len > ROUTE_STEP * 2) {
    const nx = -dy / len, ny = dx / len;
    const steps = Math.min(ROUTE_MAX_STEPS, Math.floor(len / ROUTE_STEP));
    for (let j = steps; j >= 1; j--) {
      const d = j * ROUTE_STEP;
      if (d >= len) continue;
      const ease = Math.min(1, d / 10, (len - d) / 10);
      const off = ROUTE_SWAY * ease * wobble(seed, d / ROUTE_SWAY_LENGTH);
      const t = 1 - d / len;
      ctx.lineTo(a.x + dx * t + nx * off, a.y + dy * t + ny * off);
    }
  }
  ctx.lineTo(b.x, b.y);
}

/** Add a pencil arrowhead (a "V" whose arms run on a little past the tip) at `to`, pointing along `from → to`. */
function arrowheadPath(ctx: Canvas2D, from: { x: number; y: number }, to: { x: number; y: number }, seed: number): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len <= 0) return;
  const ux = dx / len;
  const uy = dy / len;
  const baseX = to.x - ux * ARROW_LENGTH;
  const baseY = to.y - uy * ARROW_LENGTH;
  const over = 1 + 1.5 * hash01(seed, 5);
  const lean = ARROW_HALF_WIDTH * (0.85 + 0.3 * hash01(seed, 6));
  ctx.moveTo(baseX - uy * lean, baseY + ux * lean);
  ctx.lineTo(to.x + ux * over, to.y + uy * over);
  ctx.moveTo(to.x - uy * 0.6, to.y + ux * 0.6);
  ctx.lineTo(baseX + uy * ARROW_HALF_WIDTH, baseY - ux * ARROW_HALF_WIDTH);
}

/** Projected route points, reused across routes and frames. */
const routePoints: { x: number; y: number }[] = [];

function routePoint(i: number, cam: Camera, world: { x: number; y: number }): { x: number; y: number } {
  return worldToScreenInto(cam, world, routePoints[i] ?? (routePoints[i] = { x: 0, y: 0 }));
}

/**
 * Draw every moving dot's committed route as a light, unevenly dashed pencil line from the
 * dot through its target and onward waypoints, ending in a pencil arrowhead — so the player
 * can read where each dot is headed. Dots that are holding (`arrived`) or have no order draw
 * nothing. All routes go down in two strokes: the lines, then the arrowheads.
 */
export function renderRoutes(ctx: Canvas2D, dots: readonly Dot[], cam: Camera): void {
  let any = false;
  ctx.strokeStyle = ROUTE_INK;
  ctx.lineWidth = ROUTE_WIDTH;
  ctx.setLineDash(ROUTE_DASH);
  ctx.beginPath();
  for (const dot of dots) {
    if (dot.target === null || dot.arrived) continue;
    any = true;
    routePoint(0, cam, dot.pos);
    routePoint(1, cam, dot.target);
    let n = 2;
    for (const w of dot.waypoints) routePoint(n++, cam, w);
    ctx.moveTo(routePoints[0]!.x, routePoints[0]!.y);
    for (let i = 1; i < n; i++) swayLeg(ctx, routePoints[i - 1]!, routePoints[i]!, dot.id * 31 + n - i);
  }
  if (!any) {
    ctx.setLineDash(NO_DASH);
    return;
  }
  ctx.stroke();
  ctx.setLineDash(NO_DASH);
  ctx.beginPath();
  for (const dot of dots) {
    if (dot.target === null || dot.arrived) continue;
    const last = dot.waypoints.length > 0 ? dot.waypoints[dot.waypoints.length - 1]! : dot.target;
    const before = dot.waypoints.length > 1 ? dot.waypoints[dot.waypoints.length - 2]! : dot.waypoints.length === 1 ? dot.target : dot.pos;
    arrowheadPath(ctx, routePoint(0, cam, before), routePoint(1, cam, last), dot.id);
  }
  ctx.stroke();
}

/** Half-extent (px) of a capture point's owner badge; a placeholder dial. */
const OWNER_BADGE_SIZE = 5;
/** Gap (px) between the arena's edge and the badge above it; a placeholder dial. */
const OWNER_BADGE_GAP = 4;
/** Stroke width (px) of the neutral (un-owned) badge ring; a placeholder dial. */
const OWNER_BADGE_RING_WIDTH = 2;

/** Fill an axis-aligned square of half-extent `half`, centered at `(x, y)`. */
function fillSquare(ctx: Canvas2D, x: number, y: number, half: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x - half, y - half, half * 2, half * 2);
}

/** Fill an up-pointing triangle of half-extent `half`, centered at `(x, y)`. */
function fillTriangle(ctx: Canvas2D, x: number, y: number, half: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - half);
  ctx.lineTo(x + half, y + half);
  ctx.lineTo(x - half, y + half);
  ctx.fill(); // an open subpath is implicitly closed when filled — no closePath needed
}

/**
 * Draw a small owner badge above each capture point so a player can read who
 * controls it at a glance. Owner is encoded by **shape** as well as color, so it
 * never reads by hue alone (WCAG 1.4.1, "don't rely on color alone"): the first
 * default side (A) → a filled triangle, the second (B) → a filled square, any
 * further side (C–F) → a filled disc, and an un-owned point → a hollow ring — each
 * in the owner's palette color. The badge sits a fixed gap above the projected
 * arena in screen space, so it reads the same under either team's (possibly
 * flipped) camera. Capture ownership is public to both players, so — unlike a
 * committed route — every point's badge is drawn.
 */
export function renderCaptureOwners(
  ctx: Canvas2D,
  points: readonly CapturePoint[],
  cam: Camera,
): void {
  for (const point of points) {
    const p = worldToScreen(cam, point.pos);
    const arenaRadius = worldLengthToScreen(cam, point.radius);
    const x = p.x;
    const y = p.y - arenaRadius - OWNER_BADGE_GAP - OWNER_BADGE_SIZE;
    const color = ownerColor(point.owner);
    if (point.owner === null) {
      strokeCircle(ctx, x, y, OWNER_BADGE_SIZE, color, OWNER_BADGE_RING_WIDTH);
    } else if (point.owner === 'A') {
      fillTriangle(ctx, x, y, OWNER_BADGE_SIZE, color);
    } else if (point.owner === 'B') {
      fillSquare(ctx, x, y, OWNER_BADGE_SIZE, color);
    } else {
      fillCircle(ctx, x, y, OWNER_BADGE_SIZE, color);
    }
  }
}

/** Translucent fill of an objective region (a goal/base zone); a placeholder dial. */
const REGION_FILL = 'rgba(148, 163, 184, 0.12)';
/** Width of a region's boundary outline, in pixels; a placeholder dial. */
const REGION_RING_WIDTH = 1.5;
/** Half-width of a lookout's eye mark, in pixels; a placeholder dial. */
const LOOKOUT_EYE_SIZE = 6;

/**
 * Draw explicitly selected delivery goals, and regions marked for the player, as public
 * translucent areas, a circle ringed in its owner's colour. Simulation regions also define
 * spawn points, routes and triggers; those have no area mark. Vantages carry an eye independent of the goal set, inked while
 * in use.
 */
export function renderRegions(
  ctx: Canvas2D,
  regions: readonly Region[],
  cam: Camera,
  activeVantages: ReadonlySet<string> = new Set(),
  goalRegionIds: ReadonlySet<string> = new Set(),
  layout: MissionFeedbackLayout = {},
): void {
  for (const region of regions) {
    const p = worldToScreen(cam, region.pos);
    if (region.ground !== undefined) drawGround(ctx, region, cam);
    if (goalRegionIds.has(region.id) || region.marked === true) {
      if (region.shape === 'circle') {
        const r = worldLengthToScreen(cam, region.radius);
        fillCircle(ctx, p.x, p.y, r, REGION_FILL);
        strokeCircle(ctx, p.x, p.y, r, region.owner !== undefined ? ownerColor(region.owner) : COLORS.neutral, REGION_RING_WIDTH);
      } else {
        const w = worldLengthToScreen(cam, region.width);
        const h = worldLengthToScreen(cam, region.height);
        ctx.fillStyle = REGION_FILL;
        ctx.fillRect(p.x - w / 2, p.y - h / 2, w, h);
        if (region.owner !== undefined) {
          // A side's own place to go (a way out) is outlined in its colour.
          ctx.strokeStyle = ownerColor(region.owner);
          ctx.lineWidth = REGION_RING_WIDTH;
          ctx.beginPath();
          ctx.moveTo(p.x - w / 2, p.y - h / 2);
          ctx.lineTo(p.x + w / 2, p.y - h / 2);
          ctx.lineTo(p.x + w / 2, p.y + h / 2);
          ctx.lineTo(p.x - w / 2, p.y + h / 2);
          ctx.lineTo(p.x - w / 2, p.y - h / 2);
          ctx.stroke();
        }
      }
    }
    if (region.vantage !== undefined) drawLookoutEye(ctx, p.x, p.y, activeVantages.has(region.id));
  }
  const frame = missionFrames.get(regions);
  if (frame !== undefined) renderMissionFeedback(ctx, frame.state, cam, frame.viewport, frame.pixelRatio, layout.keepClear ?? []);
}

/** Pencil tints for ground that changes a fight or a march: soft wood green for cover, ochre hachures for height, wash blue for slow ground. */
const GROUND_TINT: Readonly<Record<Ground, { fill: string; ink: string }>> = {
  cover: { fill: 'rgba(77, 124, 82, 0.14)', ink: 'rgba(56, 92, 60, 0.45)' },
  height: { fill: 'rgba(176, 128, 64, 0.12)', ink: 'rgba(138, 96, 44, 0.55)' },
  slow: { fill: 'rgba(96, 128, 160, 0.14)', ink: 'rgba(72, 100, 128, 0.45)' },
};
/** Spacing of a ground tint's strokes, in world units; a placeholder dial. */
const GROUND_STROKE_EVERY = 3;

/**
 * Tint a region's ground so it reads without text: a light wash, plus strokes inside it —
 * short diagonal ticks for cover (a wood's edge), hachures pointing downhill from the centre
 * for height, and level dashes for slow ground.
 */
function drawGround(ctx: Canvas2D, region: Region, cam: Camera): void {
  const tint = GROUND_TINT[region.ground!];
  const p = worldToScreen(cam, region.pos);
  const circle = region.shape === 'circle';
  const hw = worldLengthToScreen(cam, circle ? region.radius : region.width / 2);
  const hh = worldLengthToScreen(cam, circle ? region.radius : region.height / 2);
  if (circle) fillCircle(ctx, p.x, p.y, hw, tint.fill);
  else { ctx.fillStyle = tint.fill; ctx.fillRect(p.x - hw, p.y - hh, hw * 2, hh * 2); }
  const step = Math.max(4, worldLengthToScreen(cam, GROUND_STROKE_EVERY));
  const tick = step * 0.45;
  ctx.strokeStyle = tint.ink;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = p.y - hh + step / 2; y < p.y + hh; y += step) {
    for (let x = p.x - hw + step / 2; x < p.x + hw; x += step) {
      const dx = x - p.x, dy = y - p.y;
      if (circle && dx * dx + dy * dy > (hw - tick) * (hw - tick)) continue;
      if (region.ground === 'cover') { ctx.moveTo(x - tick / 2, y + tick / 2); ctx.lineTo(x + tick / 2, y - tick / 2); }
      else if (region.ground === 'slow') { ctx.moveTo(x - tick, y); ctx.lineTo(x + tick * 0.2, y); }
      else {
        const len = Math.hypot(dx, dy) || 1;
        ctx.moveTo(x, y); ctx.lineTo(x + (dx / len) * tick, y + (dy / len) * tick);
      }
    }
  }
  ctx.stroke();
}

/** A screen rectangle in canvas (device) pixels. */
export interface ScreenRect { x: number; y: number; width: number; height: number }

/**
 * Where the HUD covers the field: `keepClear` rectangles (canvas pixels), such as an open
 * dialogue box, that notices stack below and countdown bars step around.
 */
export interface MissionFeedbackLayout { keepClear?: readonly ScreenRect[] }

function renderMissionFeedback(ctx: Canvas2D, state: MissionFeedbackSource, cam: Camera, viewport: Viewport, pixelRatio: number, keepClear: readonly ScreenRect[] = []): void {
  const feedback = missionFeedback(state);
  if (feedback.notices.length === 0 && feedback.bars.length === 0 && feedback.markers.length === 0 && feedback.escorts.length === 0) return;
  const font = ctx.font, align = ctx.textAlign, baseline = ctx.textBaseline;
  ctx.font = `600 ${12 * pixelRatio}px system-ui`;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const noticeWidth = Math.min(viewport.width - 24 * pixelRatio, 540 * pixelRatio);
  const maxChars = Math.max(12, Math.floor(noticeWidth / (7 * pixelRatio)));
  let noticeTop = 52 * pixelRatio;
  const notices = feedback.notices.map(notice => {
    const lines: string[] = [];
    for (const word of notice.text.split(/\s+/)) {
      const last = lines.length - 1;
      if (last < 0 || lines[last]!.length + word.length + 1 > maxChars) lines.push(word);
      else lines[last] += ` ${word}`;
    }
    const width = Math.min(noticeWidth, (Math.max(...lines.map(l => l.length)) * 7 + 28) * pixelRatio);
    const panel = { x: (viewport.width - width) / 2, y: noticeTop, width, height: (lines.length * 17 + 12) * pixelRatio, lines };
    for (const r of keepClear) {
      if (panel.x < r.x + r.width && panel.x + panel.width > r.x && panel.y < r.y + r.height && panel.y + panel.height > r.y) panel.y = r.y + r.height + 5 * pixelRatio;
    }
    noticeTop = panel.y + panel.height + 5 * pixelRatio;
    return panel;
  });
  const occupied = [...keepClear, ...notices.map(({ x, y, width, height }) => ({ x, y, width, height }))];
  for (const escort of feedback.escorts) {
    const p = worldToScreen(cam, escort.pos);
    const radius = worldLengthToScreen(cam, escort.radius);
    const enough = escort.count >= escort.target;
    ctx.setLineDash(enough ? [] : [4 * pixelRatio, 3 * pixelRatio]);
    strokeCircle(ctx, p.x, p.y, radius, enough ? '#254d85' : '#a84c27', 1.5 * pixelRatio);
    ctx.setLineDash([]); ctx.fillStyle = enough ? '#254d85' : '#a84c27';
    ctx.fillText?.(`Escorts ${escort.count}/${escort.target}`, p.x, p.y - radius - 9 * pixelRatio);
  }
  for (const marker of feedback.markers) {
    const p = worldToScreen(cam, marker.pos);
    const radius = Math.max(16 * pixelRatio, worldLengthToScreen(cam, marker.radius));
    strokeCircle(ctx, p.x, p.y, radius, '#254d85', 2 * pixelRatio);
    ctx.fillStyle = '#254d85';
    ctx.fillText?.(marker.label, p.x, p.y - radius - 10 * pixelRatio);
  }
  for (const bar of feedback.bars) {
    const p = worldToScreen(cam, bar.pos);
    const width = 112 * pixelRatio, height = 5 * pixelRatio;
    const panelWidth = width + 6 * pixelRatio, panelHeight = 25 * pixelRatio;
    const x = Math.max(panelWidth / 2, Math.min(viewport.width - panelWidth / 2, p.x));
    const left = x - panelWidth / 2;
    const preferredTop = Math.max(0, Math.min(viewport.height - panelHeight, p.y + 6 * pixelRatio));
    const blockers = occupied.filter(r => left < r.x + r.width && left + panelWidth > r.x);
    const candidates = [preferredTop, ...blockers.flatMap(r => [r.y + r.height + 4 * pixelRatio, r.y - panelHeight - 4 * pixelRatio])]
      .filter(top => top >= 0 && top + panelHeight <= viewport.height)
      .sort((a, b) => Math.abs(a - preferredTop) - Math.abs(b - preferredTop) || b - a);
    const top = candidates.find(y => blockers.every(r => y + panelHeight <= r.y || y >= r.y + r.height)) ?? preferredTop;
    occupied.push({ x: left, y: top, width: panelWidth, height: panelHeight });
    const y = top + 12 * pixelRatio;
    ctx.fillStyle = '#f4f0e6'; ctx.fillRect(left, top, panelWidth, panelHeight);
    ctx.fillStyle = '#3a302b'; ctx.fillText?.(bar.text, x, y - 3 * pixelRatio);
    ctx.fillStyle = '#b5aaa0'; ctx.fillRect(x - width / 2, y + 7 * pixelRatio, width, height);
    ctx.fillStyle = '#c4302b'; ctx.fillRect(x - width / 2, y + 7 * pixelRatio, width * bar.fraction, height);
  }
  for (const notice of notices) {
    ctx.fillStyle = '#f4f0e6'; ctx.fillRect(notice.x, notice.y, notice.width, notice.height);
    ctx.fillStyle = '#6f2520';
    notice.lines.forEach((line, i) => ctx.fillText?.(line, viewport.width / 2, notice.y + (14 + 17 * i) * pixelRatio));
  }
  ctx.font = font; ctx.textAlign = align; ctx.textBaseline = baseline;
}

/** A counter written over its place on the map: its readout, urgency, and where its place is drawn. */
export interface MapCounter {
  text: string;
  level: 'calm' | 'warn' | 'danger';
  loses: boolean;
  ring: { pos: Vec2; radius: number; rect?: { width: number; height: number } };
}

const COUNTER_INK = { calm: '#3a302b', warn: '#9a5b12', danger: '#b3261e' } as const;

/**
 * Write each objective counter just above its place on the map, on a paper tab, in the
 * colour of its urgency (there is no objective strip). Counters that
 * share a place stack upward.
 */
export function renderMapCounters(ctx: Canvas2D, counters: readonly MapCounter[], cam: Camera, pixelRatio: number): void {
  const { font, textAlign: align, textBaseline: baseline } = ctx;
  ctx.font = `700 ${12 * pixelRatio}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const stacked = new Map<string, number>();
  const height = 17 * pixelRatio;
  for (const counter of counters) {
    const p = worldToScreen(cam, counter.ring.pos);
    const half = counter.ring.rect === undefined ? worldLengthToScreen(cam, counter.ring.radius) : worldLengthToScreen(cam, counter.ring.rect.height / 2);
    const key = `${counter.ring.pos.x},${counter.ring.pos.y}`;
    const index = stacked.get(key) ?? 0;
    stacked.set(key, index + 1);
    const y = p.y - Math.max(10 * pixelRatio, half) - 10 * pixelRatio - index * (height + 2 * pixelRatio);
    const width = (counter.text.length * 6.6 + 12) * pixelRatio;
    ctx.fillStyle = 'rgba(244, 240, 230, 0.92)';
    ctx.fillRect(p.x - width / 2, y - height / 2, width, height);
    ctx.fillStyle = COUNTER_INK[counter.level];
    ctx.fillText?.(counter.text, p.x, y);
  }
  ctx.font = font; ctx.textAlign = align; ctx.textBaseline = baseline;
}

/**
 * Highlight what the latest spoken order points at (see `src/app/dialogue.ts`): a solid
 * ring on its area and a second ring pulsing outward from it, at least `minPx` across so a
 * small target still reads at the whole-map fit.
 */
export function renderFocusRing(ctx: Canvas2D, ring: { pos: Vec2; radius: number; rect?: { width: number; height: number } }, cam: Camera, seconds: number, pixelRatio: number): void {
  const p = worldToScreen(cam, ring.pos);
  const phase = (seconds % 1.4) / 1.4;
  if (ring.rect !== undefined) {
    const halfW = Math.max(14 * pixelRatio, worldLengthToScreen(cam, ring.rect.width / 2));
    const halfH = Math.max(14 * pixelRatio, worldLengthToScreen(cam, ring.rect.height / 2));
    const grow = 14 * pixelRatio * phase;
    strokeBox(ctx, p.x, p.y, halfW, halfH, '#254d85', 2.5 * pixelRatio);
    strokeBox(ctx, p.x, p.y, halfW + grow, halfH + grow, `rgba(37, 77, 133, ${(1 - phase).toFixed(3)})`, 2 * pixelRatio);
    return;
  }
  const radius = Math.max(14 * pixelRatio, worldLengthToScreen(cam, ring.radius));
  strokeCircle(ctx, p.x, p.y, radius, '#254d85', 2.5 * pixelRatio);
  strokeCircle(ctx, p.x, p.y, radius * (1 + 0.6 * phase), `rgba(37, 77, 133, ${(1 - phase).toFixed(3)})`, 2 * pixelRatio);
}

/** Dash pattern of a sight ring no foe is inside, in pixels; and the rings' widths, quiet and with a foe inside. */
const SIGHT_RING_DASH = [3, 4];
const SIGHT_RING_WIDTH = 1;
const SIGHT_RING_WIDTH_SEEN = 2.5;

/**
 * Ring each named unit (`HudMeta.sightRings`) that is alive — and in the viewer's sight,
 * given a fog — at the distance it notices the side it watches, in its own side's colour:
 * dashed while none of the watched side is inside, solid and heavier once one is.
 */
const rememberedSightRings = new WeakMap<FogField, Map<string, { pos: Vec2; side: SideId }>>();

export function renderSightRings(
  ctx: Canvas2D,
  dots: readonly Dot[],
  rings: readonly { entityId: string; radius: number; watches: SideId }[],
  cam: Camera,
  fog?: FogField,
): void {
  let remembered = fog === undefined ? undefined : rememberedSightRings.get(fog);
  if (fog !== undefined && remembered === undefined) {
    remembered = new Map(); rememberedSightRings.set(fog, remembered);
  }
  for (const ring of rings) {
    const dot = dots.find(d => d.entityId === ring.entityId && d.hp > 0);
    const visible = dot !== undefined && (fog === undefined || fog.shouldRender(dot));
    if (visible) remembered?.set(ring.entityId, { pos: { ...dot.pos }, side: dot.side });
    const known = visible ? dot : remembered?.get(ring.entityId);
    if (known === undefined) continue;
    if (!visible && fog !== undefined && fog.visibilityAtPoint(known.pos) > 0) {
      remembered?.delete(ring.entityId); continue;
    }
    const foeInside = visible && dots.some(d => d.side === ring.watches && d.hp > 0 && d.wild !== true && Math.hypot(d.pos.x - known.pos.x, d.pos.y - known.pos.y) <= ring.radius);
    const p = worldToScreen(cam, known.pos);
    ctx.setLineDash(foeInside ? [] : SIGHT_RING_DASH);
    strokeCircle(ctx, p.x, p.y, worldLengthToScreen(cam, ring.radius), ownerColor(known.side), foeInside ? SIGHT_RING_WIDTH_SEEN : SIGHT_RING_WIDTH);
    ctx.setLineDash([]);
  }
}

/**
 * Ring each living unit with a `shield` (an escorted VIP) at its shield radius, in its side's
 * colour: dashed while fewer than `shield.guards` of its side's living fighters stand inside,
 * solid and heavier while enough do and no blow can reach it.
 */
export function renderShieldRings(ctx: Canvas2D, dots: readonly Dot[], cam: Camera, fog?: FogField): void {
  for (const vip of dots) {
    if (vip.shield === undefined || vip.hp <= 0 || (fog !== undefined && !fog.shouldRender(vip))) continue;
    const { radius, guards } = vip.shield;
    const inside = dots.filter(
      (d) => d !== vip && d.side === vip.side && d.hp > 0 && d.role !== 'civilian' && Math.hypot(d.pos.x - vip.pos.x, d.pos.y - vip.pos.y) <= radius,
    ).length;
    const shielded = inside >= guards;
    const p = worldToScreen(cam, vip.pos);
    ctx.setLineDash(shielded ? [] : SIGHT_RING_DASH);
    strokeCircle(ctx, p.x, p.y, worldLengthToScreen(cam, radius), ownerColor(vip.side), shielded ? SIGHT_RING_WIDTH_SEEN : SIGHT_RING_WIDTH);
    ctx.setLineDash([]);
  }
}

/** An eye: an almond outline round a pupil, inked while the lookout is in use. */
function drawLookoutEye(ctx: Canvas2D, x: number, y: number, inUse: boolean): void {
  const color = inUse ? COLORS.hudText : COLORS.neutral;
  const s = LOOKOUT_EYE_SIZE;
  ctx.strokeStyle = color;
  ctx.lineWidth = inUse ? 2 : 1.25;
  // The almond: two arcs of circles centred above and below, meeting at the corners (x ± s, y).
  ctx.beginPath();
  ctx.arc(x, y + s, s * Math.SQRT2, -0.75 * Math.PI, -0.25 * Math.PI);
  ctx.arc(x, y - s, s * Math.SQRT2, 0.25 * Math.PI, 0.75 * Math.PI);
  ctx.stroke();
  fillCircle(ctx, x, y, s / 3, color);
}

/** Progress-ring start angle: 12 o'clock, so it fills clockwise from the top. */
const PROGRESS_START = -Math.PI / 2;
/** Width of a payload's progress ring, in pixels; a placeholder dial. */
const PAYLOAD_RING_WIDTH = 2;
/** Gap (px) between the cart disc and its progress ring; a placeholder dial. */
const PAYLOAD_RING_GAP = 1;

/**
 * Draw each {@link Payload} as a wheeled cart with a minimum screen size at its current position in its
 * escorting side's color, encircled by a 0→1 progress ring (12 o'clock, clockwise)
 * that fills as the cart nears its goal. Payloads are public objectives, so every
 * one is drawn.
 */
export function renderPayloads(ctx: Canvas2D, payloads: readonly Payload[], cam: Camera, pixelRatio = 1): void {
  for (const payload of payloads) {
    ctx.strokeStyle = '#807766';
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    payload.path.forEach((v, i) => {
      const s = worldToScreen(cam, v);
      if (i === 0) ctx.moveTo(s.x, s.y); else ctx.lineTo(s.x, s.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    for (const checkpoint of [...payload.checkpoints, payload.progressTicks]) {
      const at = worldToScreen(cam, payloadPosition(payload.path, checkpoint / payload.progressTicks));
      strokeCircle(ctx, at.x, at.y, 6, payload.progress >= checkpoint ? teamColor(payload.side) : '#807766', 2);
    }
    const p = worldToScreen(cam, payload.pos);
    // The radius is the escort contact area, not the cart's physical silhouette.
    strokeCircle(ctx,p.x,p.y,worldLengthToScreen(cam,payload.radius),'rgba(100,94,82,0.2)',0.75);
    const halfWidth = Math.max(worldLengthToScreen(cam, 3), 6 * pixelRatio);
    const halfHeight = Math.max(worldLengthToScreen(cam, 2), 3 * pixelRatio);
    drawVehicle(ctx, p.x, p.y, halfWidth, halfHeight, teamColor(payload.side), pixelRatio);
    const r = Math.max(worldLengthToScreen(cam, 3.6), Math.hypot(halfWidth, halfHeight));
    fillCircle(ctx, p.x, p.y, pixelRatio, teamColor(payload.side));

    const fraction = payload.progressTicks > 0 ? Math.min(payload.progress / payload.progressTicks, 1) : 0;
    ctx.strokeStyle = COLORS.hudText;
    ctx.lineWidth = PAYLOAD_RING_WIDTH * pixelRatio;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + (PAYLOAD_RING_WIDTH + PAYLOAD_RING_GAP) * pixelRatio, PROGRESS_START, PROGRESS_START + TWO_PI * fraction);
    ctx.stroke();
  }
}

/** Width of a flag marker's outline ring, in pixels; a placeholder dial. */
const FLAG_RING_WIDTH = 1;

/**
 * Draw each {@link Flag} as a filled marker at its current position — its home base
 * when idle, or riding its carrier while carried (the sim keeps `pos` in step) — in
 * the flag's side color, with a light outline ring so it reads as an objective, not
 * a dot. Flags are public objectives, so every one is drawn.
 */
export function renderFlags(ctx: Canvas2D, flags: readonly Flag[], cam: Camera): void {
  for (const flag of flags) {
    const p = worldToScreen(cam, flag.pos);
    const r = worldLengthToScreen(cam, flag.radius);
    if (flag.id === 'plans') {
      const size = Math.max(7, r);
      ctx.fillStyle = '#f4e4b8'; ctx.strokeStyle = '#453a2a'; ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.x - size, p.y - size); ctx.lineTo(p.x + size * 0.5, p.y - size);
      ctx.lineTo(p.x + size, p.y - size * 0.5); ctx.lineTo(p.x + size, p.y + size);
      ctx.lineTo(p.x - size, p.y + size); ctx.lineTo(p.x - size, p.y - size);
      ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p.x - size * 0.55, p.y - size * 0.2); ctx.lineTo(p.x + size * 0.5, p.y - size * 0.2);
      ctx.moveTo(p.x - size * 0.55, p.y + size * 0.35); ctx.lineTo(p.x + size * 0.3, p.y + size * 0.35);
      ctx.stroke();
      continue;
    }
    fillCircle(ctx, p.x, p.y, r, teamColor(flag.side));
    strokeCircle(ctx, p.x, p.y, r + FLAG_RING_WIDTH, COLORS.hudText, FLAG_RING_WIDTH);
  }
}

/** Roofed buildings drawn as overhead pencil plans by {@link renderArchitecture}, never by raster art. */
const ARCHITECTURE = new Set(['church', 'cloister', 'tower']);
const ROOF = '#ddd5c6';
const GARTH = '#ece7dc';

/**
 * Roofed buildings as overhead pencil plans over their exact footprints:
 * - `church`: a range roofed with a ridge along its length and eave strokes on one side;
 *   as a circle, an apse whose roof lines run out from its centre;
 * - `cloister`: a roofed walk round an open garth, its arcade dotted along the garth and a
 *   well at its heart;
 * - `tower`: a square with a hipped roof, a hip from each corner to the peak.
 */
function renderArchitecture(ctx: Canvas2D, obstacles: readonly Obstacle[], cam: Camera): void {
  const buildings = obstacles.filter((o) => !o.inactive && ARCHITECTURE.has(o.appearance ?? ''));
  // Every roof first, then the lines: a range's walls stop where they run under a joining
  // roof (the nave under the transept, the apse's rim), so a cross reads as one building.
  for (const o of buildings) {
    if (o.footprint.kind === 'circle') {
      const c = worldToScreen(cam, o.pos);
      fillCircle(ctx, c.x, c.y, worldLengthToScreen(cam, o.footprint.radius), ROOF);
    } else {
      fillOrientedRect(ctx, o.pos, o.footprint, cam, ROOF);
    }
  }
  for (const o of buildings) {
    const under = (p: Vec2) => buildings.some((b) => b !== o && footprintBlocksPoint(b.footprint, b.pos, p.x, p.y, -0.2));
    const wall = (a: Vec2, b: Vec2) => clippedPencilLine(ctx, cam, a, b, under);
    const fp = o.footprint;
    if (fp.kind === 'circle') {
      const rim = Array.from({ length: 16 }, (_, i) => ({ x: o.pos.x + Math.cos((i / 16) * TWO_PI) * fp.radius, y: o.pos.y + Math.sin((i / 16) * TWO_PI) * fp.radius }));
      rim.forEach((p, i) => wall(p, rim[(i + 1) % rim.length]!));
      for (let i = 0; i < 16; i += 2) pencilLine(ctx, cam, o.pos, rim[i]!);
      continue;
    }
    const along = fp.halfWidth >= fp.halfHeight ? fp.axis : { x: -fp.axis.y, y: fp.axis.x };
    const across = { x: -along.y, y: along.x };
    const length = Math.max(fp.halfWidth, fp.halfHeight);
    const breadth = Math.min(fp.halfWidth, fp.halfHeight);
    const at = (u: number, v: number) => ({ x: o.pos.x + along.x * u + across.x * v, y: o.pos.y + along.y * u + across.y * v });
    const outline = (l: number, b: number, line: (a: Vec2, b: Vec2) => void) => {
      const corners = [at(-l, -b), at(l, -b), at(l, b), at(-l, b)];
      corners.forEach((p, i) => line(p, corners[(i + 1) % 4]!));
    };
    outline(length, breadth, wall);
    if (o.appearance === 'church') {
      pencilLine(ctx, cam, at(-length, 0), at(length, 0), true);
      for (let u = -length + 1.5; u < length; u += 2.5) {
        const eave = at(u, breadth);
        if (!under(eave)) pencilLine(ctx, cam, eave, at(u, breadth - Math.min(1.2, breadth / 2)));
      }
    } else if (o.appearance === 'cloister') {
      const walk = Math.min(breadth * 0.5, 3);
      const [gl, gb] = [length - walk, breadth - walk];
      fillOrientedRect(ctx, o.pos, { kind: 'rect', halfWidth: along === fp.axis ? gl : gb, halfHeight: along === fp.axis ? gb : gl, axis: fp.axis }, cam, GARTH);
      outline(gl, gb, (a, b) => pencilLine(ctx, cam, a, b));
      for (let u = -gl; u <= gl + 1e-6; u += 2) {
        for (const v of [-gb, gb]) {
          const p = worldToScreen(cam, at(u, v));
          fillCircle(ctx, p.x, p.y, worldLengthToScreen(cam, 0.22), '#8e8678');
        }
      }
      const well = worldToScreen(cam, o.pos);
      fillCircle(ctx, well.x, well.y, worldLengthToScreen(cam, Math.min(0.9, gb / 2)), '#a79d8d');
    } else {
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) pencilLine(ctx, cam, at(u * length, v * breadth), o.pos, true);
    }
  }
}

/** A dark pencil line from `a` to `b`, left out wherever it runs `under` something (in short steps). */
function clippedPencilLine(ctx: Canvas2D, cam: Camera, a: Vec2, b: Vec2, under: (p: Vec2) => boolean): void {
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 1));
  const point = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  let runStart: number | null = null;
  for (let i = 0; i <= steps; i++) {
    const open = i < steps && !under(point((i + 0.5) / steps));
    if (open && runStart === null) runStart = i;
    if (!open && runStart !== null) {
      pencilLine(ctx, cam, point(runStart / steps), point(i / steps), true);
      runStart = null;
    }
  }
}

/** A restrained graphite stroke with stable pressure changes and a faint searching line. */
function pencilLine(ctx: Canvas2D, cam: Camera, a: {x: number; y: number}, b: {x: number; y: number}, dark = false): void {
  const length = Math.hypot(b.x-a.x,b.y-a.y);
  if (!length) return;
  const nx = -(b.y-a.y)/length, ny = (b.x-a.x)/length;
  const segments = Math.max(1, Math.ceil(length/3));
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < segments; i++) {
      const t = i/segments, u = (i+0.96)/segments;
      const grain = Math.sin(a.x*1.7+a.y*2.3+i*5.1);
      const offset = pass === 0 ? grain*0.07 : 0.22+grain*0.08;
      const p = worldToScreen(cam,{x:a.x+(b.x-a.x)*t+nx*offset,y:a.y+(b.y-a.y)*t+ny*offset});
      const q = worldToScreen(cam,{x:a.x+(b.x-a.x)*u+nx*offset,y:a.y+(b.y-a.y)*u+ny*offset});
      ctx.strokeStyle = pass ? 'rgba(77,73,65,0.14)' : dark ? `rgba(67,65,60,${0.57+grain*0.12})` : `rgba(99,94,82,${0.23+grain*0.07})`;
      ctx.lineWidth = Math.max(0.45,worldLengthToScreen(cam,pass ? 0.12 : 0.23+grain*0.04));
      ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
    }
  }
}

/**
 * Every timetabled train on its track where its timer's run puts it (see `trainCars`):
 * pencilled overhead cars over the rails, a dark engine with a chimney ahead of pale
 * wagons. Drawn above bridges (a viaduct's deck) and below units.
 */
function renderTrains(ctx: Canvas2D, scenery: readonly MapScenery[], timerRun: (timerId: string) => number, cam: Camera): void {
  for (const s of scenery) {
    if (s.kind !== 'train') continue;
    if (s.vehicle === 'boat') {
      for (const hull of trainCars(s, timerRun(s.timerId))) renderBoat(ctx, hull, cam);
      continue;
    }
    for (const car of trainCars(s, timerRun(s.timerId))) {
      const half = CAR_LENGTH / 2 - 0.2;
      fillOrientedRect(ctx, car.pos, { kind: 'rect', halfWidth: half, halfHeight: 2.1, axis: car.axis }, cam, car.engine ? '#8d887d' : '#efebdf');
      const at = (u: number, v: number) => ({ x: car.pos.x + car.axis.x * u - car.axis.y * v, y: car.pos.y + car.axis.y * u + car.axis.x * v });
      for (const v of [-2.1, 2.1]) pencilLine(ctx, cam, at(-half, v), at(half, v), true);
      for (const u of [-half, half]) pencilLine(ctx, cam, at(u, -2.1), at(u, 2.1), true);
      if (car.engine) {
        const chimney = worldToScreen(cam, at(half - 1.6, 0));
        fillCircle(ctx, chimney.x, chimney.y, worldLengthToScreen(cam, 0.8), COLORS.hudText);
      } else {
        pencilLine(ctx, cam, at(-half + 1, 0), at(half - 1, 0));
      }
    }
  }
}

/** A boat seen from above: a pale wooden hull with a pointed bow, a pencilled outline, thwarts and a mast. */
function renderBoat(ctx: Canvas2D, hull: TrainCar, cam: Camera): void {
  const half = BOAT_LENGTH / 2;
  const beam = 2.8;
  const at = (u: number, v: number) => ({ x: hull.pos.x + hull.axis.x * u - hull.axis.y * v, y: hull.pos.y + hull.axis.y * u + hull.axis.x * v });
  const outline = [at(-half, -beam * 0.8), at(half - 4, -beam), at(half, 0), at(half - 4, beam), at(-half, beam * 0.8)];
  ctx.fillStyle = '#e4d6bb';
  ctx.beginPath();
  [...outline, outline[0]!].forEach((p, i) => {
    const s = worldToScreen(cam, p);
    if (i === 0) ctx.moveTo(s.x, s.y);
    else ctx.lineTo(s.x, s.y);
  });
  ctx.fill();
  outline.forEach((p, i) => pencilLine(ctx, cam, p, outline[(i + 1) % outline.length]!, true));
  for (const u of [-half + 3, 0, half - 6]) pencilLine(ctx, cam, at(u, -beam * 0.8), at(u, beam * 0.8));
  const mast = worldToScreen(cam, at(1.5, 0));
  fillCircle(ctx, mast.x, mast.y, worldLengthToScreen(cam, 0.7), COLORS.hudText);
}

/** A road's two edges, `half` either side of its course, mitred at each bend (capped at twice `half`). */
function roadEdges(points: readonly {x: number; y: number}[], half: number): [{x: number; y: number}[], {x: number; y: number}[]] {
  const normal = (a: {x: number; y: number}, b: {x: number; y: number}) => {
    const length = Math.hypot(b.x-a.x,b.y-a.y);
    return length ? {x:-(b.y-a.y)/length,y:(b.x-a.x)/length} : null;
  };
  const left: {x: number; y: number}[] = [], right: {x: number; y: number}[] = [];
  for (let i=0;i<points.length;i++) {
    const p=points[i]!;
    const before=i>0?normal(points[i-1]!,p):null, after=i<points.length-1?normal(p,points[i+1]!):null;
    const n1=before??after, n2=after??before;
    if (!n1 || !n2) continue;
    let mx=n1.x+n2.x,my=n1.y+n2.y;
    const ml=Math.hypot(mx,my);
    if (ml<1e-6) { mx=n1.x; my=n1.y; } else { mx/=ml; my/=ml; }
    const reach=Math.min(2*half, half/Math.max(1e-6,mx*n1.x+my*n1.y));
    left.push({x:p.x+mx*reach,y:p.y+my*reach});
    right.push({x:p.x-mx*reach,y:p.y-my*reach});
  }
  return [left,right];
}

/** Architectural ground marks: exposed paper, occasional joints, and hand-pencilled rails. */
export function renderMapScenery(ctx: Canvas2D, scenery: readonly MapScenery[], cam: Camera): void {
  const previousFont = ctx.font, previousAlign = ctx.textAlign;
  for (const s of scenery) {
    if (s.kind !== 'road') continue;
    // Both edges are offset polylines mitred at each bend, so a turning road keeps its width without gaps.
    const edges = roadEdges(s.points, s.width/2);
    for (const edge of edges) for (let i=1;i<edge.length;i++) pencilLine(ctx,cam,edge[i-1]!,edge[i]!,true);
  }
  for (const s of scenery) {
    if (s.kind === 'rail' || s.kind === 'road' || s.kind === 'train' || s.kind === 'label' || s.kind === 'bridge' || s.kind === 'cottage') continue;
    const x = s.pos.x-s.width/2, y = s.pos.y-s.height/2;
    if (s.kind === 'platform') {
      pencilLine(ctx,cam,{x,y},{x:x+s.width,y},true);
      pencilLine(ctx,cam,{x,y:y+s.height},{x:x+s.width,y:y+s.height},true);
      for (let u=5;u<s.width;u+=9) pencilLine(ctx,cam,{x:x+u,y:y+0.6},{x:x+u,y:y+s.height-0.6});
    } else {
      // Short interrupted paving joints suggest a surface without a rectangular paint fill.
      for (let u=6;u<s.width-3;u+=13) {
        const v = s.kind === 'floor' ? 5 + ((Math.floor(u/13)%2)*Math.max(4,s.height-12)) : s.height/2;
        pencilLine(ctx,cam,{x:x+u,y:y+v},{x:x+u+3,y:y+v});
        if (s.kind === 'floor') pencilLine(ctx,cam,{x:x+u,y:y+v},{x:x+u,y:y+v+2});
      }
    }
  }
  for (const s of scenery) {
    if (s.kind !== 'rail') continue;
    for (let i=1;i<s.points.length;i++) {
      const a=s.points[i-1]!,b=s.points[i]!,length=Math.hypot(b.x-a.x,b.y-a.y);
      if (!length) continue;
      const dx=(b.x-a.x)/length,dy=(b.y-a.y)/length;
      const at=(u:number,v:number)=>({x:a.x+dx*u-dy*v,y:a.y+dy*u+dx*v});
      for (let u=0;u<=length;u+=4.5) pencilLine(ctx,cam,at(u,-1.9),at(u,1.9));
      for (const v of [-1.2,1.2]) pencilLine(ctx,cam,at(0,v),at(length,v),true);
    }
  }
  for (const s of scenery) {
    if (s.kind !== 'label' || !ctx.fillText) continue;
    const p=worldToScreen(cam,s.pos);
    ctx.font=`${Math.max(8,worldLengthToScreen(cam,2.1))}px Georgia, serif`;
    ctx.textAlign='center';ctx.fillStyle='#898479';ctx.fillText(s.text,p.x,p.y);
  }
  if (previousFont !== undefined) ctx.font=previousFont;
  if (previousAlign !== undefined) ctx.textAlign=previousAlign;
}


/** Walkable architectural illustrations above banks, below objectives and armies. */
function renderStructures(ctx: Canvas2D, scenery: readonly MapScenery[], obstacles: readonly Obstacle[], cam: Camera, art?: FieldArt): void {
  for (const s of scenery) {
    if (s.kind !== 'bridge' && s.kind !== 'cottage') continue;
    if (s.kind === 'bridge' && s.closedBy && obstacles.some(o => o.id === s.closedBy && !o.inactive)) continue;
    if (art?.scenery?.(s, cam)) continue;
    const angle = s.kind === 'bridge' ? s.angle ?? 0 : 0;
    const ax = Math.cos(angle), ay = Math.sin(angle);
    const at = (u: number, v: number) => worldToScreen(cam, {
      x: s.pos.x + ax * u * s.width - ay * v * s.height,
      y: s.pos.y + ay * u * s.width + ax * v * s.height,
    });
    const line = (points: readonly (readonly [number, number])[]) => {
      ctx.beginPath();
      points.forEach(([u, v], i) => {
        const p = at(u, v);
        if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    };
    ctx.strokeStyle = '#777166';
    ctx.lineWidth = 1;
    if (s.kind === 'bridge') {
      // An overhead deck and parapets, with no perspective or exposed side faces.
      const fill = (points: readonly (readonly [number, number])[], color: string) => {
        ctx.beginPath();
        points.forEach(([u, v], i) => {
          const p = at(u, v);
          if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        });
        ctx.fillStyle = color; ctx.fill();
      };
      fill([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], '#e7e2d7');
      ctx.lineWidth = Math.max(0.65, worldLengthToScreen(cam, 0.16));
      for (const v of [-0.5, 0.5]) {
        fill([[-0.5, v], [0.5, v], [0.5, v * 0.78], [-0.5, v * 0.78]], '#d5cfc2');
        line([[-0.5, v], [0.5, v]]);
        line([[-0.5, v * 0.78], [0.5, v * 0.78]]);
        for (let u = -0.5; u <= 0.5; u += 0.125) line([[u, v], [u, v * 0.78]]);
      }
    } else {
      line([[-0.5, -0.1], [-0.2, -0.5], [0.1, -0.1], [-0.5, -0.1]]);
      line([[-0.45, -0.1], [-0.45, 0.45], [0.05, 0.45], [0.05, -0.1]]);
      line([[-0.3, 0.45], [-0.3, 0.15], [-0.15, 0.15], [-0.15, 0.45]]);
      line([[0.25, 0.5], [0.25, -0.4], [0.5, -0.4], [0.5, 0.5]]);
      line([[0.2, -0.4], [0.375, -0.6], [0.55, -0.4]]);
    }
  }
}

/** The refusal colour (a pencil red), as `r, g, b`. */
const REFUSAL_RGB = '196, 48, 43';
const REFUSAL_INK = '#c4302b';
/** How long a refusal cue stays on screen after the release, in seconds. */
const REFUSAL_SECONDS = 0.8;

/** A refused order to show: a drag that grabbed no one, or one that grabbed only units that take no orders. */
export interface RefusalView {
  kind: 'empty' | 'locked';
  center: { x: number; y: number };
  /** World radius of the grab ring. */
  radius: number;
  /** Seconds since the order was refused (0 while the drag is still held). */
  age: number;
}

/**
 * Draw a refused order where the grab was, in red pencil: a hand-drawn ring (at least 10 px)
 * with a pencil cross through it for an empty grab or a padlock in it for units that take no
 * orders, smudging out (fainter, softer, a little wider) over {@link REFUSAL_SECONDS}.
 */
export function renderRefusal(ctx: Canvas2D, view: RefusalView, cam: Camera): void {
  if (view.age >= REFUSAL_SECONDS) return;
  const fade = 1 - Math.max(0, view.age) / REFUSAL_SECONDS;
  const p = worldToScreen(cam, view.center);
  const r = Math.max(10, worldLengthToScreen(cam, view.radius)) * (1 + 0.15 * (1 - fade));
  const seed = markSeed(view.center.x, view.center.y);
  const pencil = { ink: REFUSAL_INK, alpha: 0.95 * fade, width: 2.6 * (1 + 0.5 * (1 - fade)), seed };
  ctx.setLineDash([]);
  sketchRing(ctx, p.x, p.y, r, pencil);
  if (view.kind === 'empty') sketchCross(ctx, p.x, p.y, r * 0.5, { ...pencil, seed: seed + 7 });
  else drawPadlock(ctx, p.x, p.y, Math.min(r * 0.45, 9), `rgba(${REFUSAL_RGB}, ${(0.95 * fade).toFixed(3)})`);
}

/** A padlock of half-size `s` centred at (x, y): a filled body under a stroked shackle. */
function drawPadlock(ctx: Canvas2D, x: number, y: number, s: number, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(x - s, y - s * 0.15, s * 2, s * 1.35);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, s * 0.35);
  ctx.beginPath();
  ctx.arc(x, y - s * 0.15, s * 0.65, Math.PI, 0);
  ctx.stroke();
}

/** Smallest on-screen dot radius (px) that carries a lock badge; smaller dots would be buried by it. */
const LOCK_BADGE_MIN_RADIUS = 3;

/**
 * A small graphite padlock beside each given unit — the app passes the viewer's own units
 * that will not take a move order (input's `unorderableUnits`) — so the player knows
 * before trying. Skipped for units too small on screen to carry it.
 */
export function renderLockBadges(ctx: Canvas2D, dots: readonly Dot[], cam: Camera): void {
  for (const dot of dots) {
    const r = worldLengthToScreen(cam, dot.radius);
    if (r < LOCK_BADGE_MIN_RADIUS) continue;
    const p = worldToScreen(cam, dot.pos);
    const s = Math.min(6, Math.max(2.5, r * 0.55));
    drawPadlock(ctx, p.x + r * 0.9, p.y - r * 0.9, s, 'rgba(38, 49, 59, 0.85)');
  }
}

/** Mean cohesion loss at which a classic-combat group's arcs appear. */
const FLANK_MIN_LOSS = 0.12;
/** Peak `Dot.flanked` at which a manoeuvre-combat group's arcs appear. */
const FLANKED_MIN = 0.15;
/** The bearing sectors round a group that arcs fill. */
const FLANK_SECTORS = 8;
/** Extra edge-to-edge gap (world units) at which an enemy counts as hitting a group. */
const FLANK_CONTACT = 1.5;
/** Reused per frame: formations by cohesion group id, their member lists, and the sectors hit. */
const flankGroups = new Map<number, Dot[]>();
const flankMembers: Dot[][] = [];
const flankHit = new Uint8Array(FLANK_SECTORS);

/** The sector (0..FLANK_SECTORS-1) a bearing of (dx, dy) falls in, east = 0, clockwise on screen. */
function flankSector(dx: number, dy: number): number {
  const i = Math.round(Math.atan2(dy, dx) / (TWO_PI / FLANK_SECTORS)) % FLANK_SECTORS;
  return (i + FLANK_SECTORS) % FLANK_SECTORS;
}

/**
 * Red arcs round a formation (of 3 or more) on each side, one of eight bearings, where
 * it is being hit in a way the combat rules punish; brighter the worse it is. The arcs
 * follow the side a blow lands on (from the member it touches to the foe), so a long
 * line fought along one front is struck from one bearing even at its two ends. Works
 * for either army and skips dots the viewer's fog hides.
 *
 * - **Manoeuvre combat** (the formation has a `front`): lit while any member's
 *   `flanked` is at least {@link FLANKED_MIN}, a smoothed cue that flank or rear
 *   blows are dealing extra damage, on the contact sides more than 90° off the front (the
 *   sim's own flank test). If a foe is in contact but no contact side reads that way
 *   (the sim measures blows between formation centres), the arc goes behind the front.
 *   With no foe in contact nothing is drawn, though `flanked` is still easing out.
 * - **Classic combat** (no `front`; campaign missions not yet retuned): there is no
 *   flank damage, so only broken cohesion, which costs the formation damage it deals, lights the arcs,
 *   on every side in contact.
 */
export function renderFlankArcs(ctx: Canvas2D, dots: readonly Dot[], cam: Camera, fog?: FogField, pixelRatio = 1): void {
  flankGroups.clear();
  let groups = 0;
  // Keyed by group id alone: it is the id of the group's seed dot, so never shared across sides.
  for (const d of dots) {
    if (d.cohesionGroupId === undefined || d.wild === true || d.role === 'civilian') continue;
    if (fog !== undefined && !fog.shouldRender(d)) continue;
    let members = flankGroups.get(d.cohesionGroupId);
    if (members === undefined) {
      members = flankMembers[groups] ??= [];
      members.length = 0;
      groups++;
      flankGroups.set(d.cohesionGroupId, members);
    }
    members.push(d);
  }
  for (let g = 0; g < groups; g++) {
    const members = flankMembers[g]!;
    const n = members.length;
    if (n < 3) continue;
    let loss = 0, peak = 0, cx = 0, cy = 0;
    let front: Vec2 | undefined;
    for (const m of members) {
      loss += Math.max(0, Math.min(1, m.cohesionLoss ?? 0));
      peak = Math.max(peak, Math.min(1, m.flanked ?? 0));
      cx += m.pos.x;
      cy += m.pos.y;
      front ??= m.front;
    }
    loss /= n; cx /= n; cy /= n;
    const strength = front !== undefined ? peak : loss;
    if (front !== undefined ? peak < FLANKED_MIN : loss < FLANK_MIN_LOSS) continue;
    let extent = 0;
    for (const m of members) extent = Math.max(extent, Math.hypot(m.pos.x - cx, m.pos.y - cy) + m.radius);
    const side = members[0]!.side;
    flankHit.fill(0);
    let lit = false;
    let contact = false;
    for (const foe of dots) {
      if (foe.side === side || foe.wild === true || foe.role === 'civilian') continue;
      if (Math.hypot(foe.pos.x - cx, foe.pos.y - cy) > extent + foe.radius + FLANK_CONTACT) continue;
      if (fog !== undefined && !fog.shouldRender(foe)) continue;
      let touched: Dot | undefined;
      for (const m of members) {
        if (Math.hypot(foe.pos.x - m.pos.x, foe.pos.y - m.pos.y) <= m.radius + foe.radius + FLANK_CONTACT) { touched = m; break; }
      }
      if (touched === undefined) continue;
      contact = true;
      const dx = foe.pos.x - touched.pos.x, dy = foe.pos.y - touched.pos.y;
      if (front !== undefined) {
        const facing = touched.front ?? front;
        const length = Math.hypot(dx, dy);
        if (length === 0 || (dx * facing.x + dy * facing.y) / length >= FLANK.flankFromCos) continue;
      }
      flankHit[flankSector(dx, dy)] = 1;
      lit = true;
    }
    if (!lit && contact && front !== undefined) {
      flankHit[flankSector(-front.x, -front.y)] = 1;
      lit = true;
    }
    if (!lit) continue;
    const c = worldToScreen(cam, { x: cx, y: cy });
    const r = worldLengthToScreen(cam, extent) + 4 * pixelRatio;
    ctx.setLineDash(NO_DASH);
    ctx.strokeStyle = `rgba(196, 48, 43, ${(0.55 + 0.45 * strength).toFixed(3)})`;
    ctx.lineWidth = 3.5 * pixelRatio;
    const half = (Math.PI / FLANK_SECTORS) * 0.85;
    for (let i = 0; i < FLANK_SECTORS; i++) {
      if (flankHit[i] === 0) continue;
      const mid = i * (TWO_PI / FLANK_SECTORS);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, mid - half, mid + half);
      ctx.stroke();
    }
  }
  flankGroups.clear();
}

/** Dash (on, off) of an AI intent arrow, in CSS pixels; scaled into `intentDash` per frame. */
const INTENT_DASH = [7, 6] as const;
const intentDash = [0, 0];
/** Arrowhead length and half-width of an AI intent arrow, in CSS pixels. */
const INTENT_HEAD = 11;
const INTENT_HEAD_HALF = 6;
/** Intent arrow stroke per side, built once. */
const intentStrokes = new Map<string, string>();

/**
 * The easy AI's telegraph: a faint dashed arrow in the wave's colour from where each of
 * its attacking waves stands now (the centre of its dots the viewer can see) to the
 * point it is heading for, so a new player can see the attack coming and answer it. A
 * wave none of whose dots the viewer can see (or that has been wiped out) draws nothing,
 * so the arrow never gives away hidden enemies.
 */
export function renderAiIntents(ctx: Canvas2D, intents: readonly AttackIntent[], dots: readonly Dot[], cam: Camera, fog?: FogField, pixelRatio = 1): void {
  if (intents.length === 0) return;
  intentDash[0] = INTENT_DASH[0] * pixelRatio;
  intentDash[1] = INTENT_DASH[1] * pixelRatio;
  ctx.lineWidth = 2.5 * pixelRatio;
  for (const intent of intents) {
    let n = 0, x = 0, y = 0;
    let side: SideId | undefined;
    for (const d of dots) {
      if (!intent.ids.includes(d.id) || (fog !== undefined && !fog.shouldRender(d))) continue;
      n++;
      x += d.pos.x;
      y += d.pos.y;
      side = d.side;
    }
    if (n === 0 || side === undefined) continue;
    let stroke = intentStrokes.get(side);
    if (stroke === undefined) intentStrokes.set(side, (stroke = `rgba(${sideRgb(side)}, 0.6)`));
    const from = worldToScreen(cam, { x: x / n, y: y / n });
    const to = worldToScreen(cam, intent.to);
    const dx = to.x - from.x, dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;
    const ux = dx / length, uy = dy / length;
    ctx.strokeStyle = stroke;
    ctx.setLineDash(intentDash);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    const back = INTENT_HEAD * pixelRatio, half = INTENT_HEAD_HALF * pixelRatio;
    ctx.setLineDash(NO_DASH);
    ctx.beginPath();
    ctx.moveTo(to.x - ux * back - uy * half, to.y - uy * back + ux * half);
    ctx.lineTo(to.x, to.y);
    ctx.lineTo(to.x - ux * back + uy * half, to.y - uy * back - ux * half);
    ctx.stroke();
  }
  ctx.setLineDash(NO_DASH);
}

/** Public ground marks for a fixed incoming attack; independent of authored objective marks. */
export function renderBombardments(ctx: Canvas2D, attacks: readonly BombardmentView[], regions: readonly Region[], cam: Camera, elapsed: number): void {
  for (const attack of attacks) {
    const region = regions.find(r => r.id === attack.regionId);
    if (region === undefined) continue;
    const warning = attack.warningTicks > 0;
    const pulse = 0.5 - 0.5 * Math.cos(TWO_PI * elapsed / (warning ? 0.9 : 0.5));
    const alpha = warning ? 0.12 + 0.12 * pulse : 0.22 + 0.1 * pulse;
    const fill = `rgba(194, 65, 28, ${alpha})`;
    const stroke = warning ? '#a54325' : '#d13b18';
    const p = worldToScreen(cam, region.pos);
    ctx.setLineDash(warning ? [5, 4] : []);
    if (region.shape === 'circle') {
      const radius = worldLengthToScreen(cam, region.radius);
      fillCircle(ctx, p.x, p.y, radius, fill);
      strokeCircle(ctx, p.x, p.y, radius, stroke, warning ? 2 : 3);
    } else {
      const width = worldLengthToScreen(cam, region.width), height = worldLengthToScreen(cam, region.height);
      ctx.fillStyle = fill; ctx.fillRect(p.x - width / 2, p.y - height / 2, width, height);
      ctx.strokeStyle = stroke; ctx.lineWidth = warning ? 2 : 3;
      ctx.beginPath(); ctx.moveTo(p.x - width / 2, p.y - height / 2); ctx.lineTo(p.x + width / 2, p.y - height / 2);
      ctx.lineTo(p.x + width / 2, p.y + height / 2); ctx.lineTo(p.x - width / 2, p.y + height / 2); ctx.lineTo(p.x - width / 2, p.y - height / 2); ctx.stroke();
    }
    ctx.setLineDash([]);
  }
}

/** World units round a village's centre its marker (ring, name and company line) covers. */
const VILLAGE_MARK_REACH = 6;

/**
 * Whether a village is drawn above the fog rather than on the ground: on a hidden map, a
 * village that has changed hands (known to every side) whose marker the viewer's side has
 * not fully scouted. Only the marker goes above the fog; the ground round it stays fogged.
 */
export function villageAboveFog(fog: FogField | undefined, v: VillageState): boolean {
  return fog !== undefined && fog.dark && v.revealed && !fog.isDiscoveredArea(v.site.pos, v.site.radius + VILLAGE_MARK_REACH);
}

/**
 * The villages of {@link villageAboveFog}, drawn over the fog: the ring and wash in the
 * holder's live colour, the name and the holder's company. Nothing that would give away men
 * in the fog (a claim in progress, a contest, the company clock) is drawn.
 */
export function renderVillagesAboveFog(ctx: Canvas2D, villages: readonly VillageState[], cam: Camera, fog: FogField, pixelRatio: number): void {
  renderVillages(ctx, villages, cam, pixelRatio, (v) => villageAboveFog(fog, v), true);
}

/**
 * Villages: a pencilled ring in the holder's colour (grey when nobody
 * holds it) washed by a claim in progress, an arc that fills toward the next company, the
 * village's name, and what a company there is worth to each side (`+3 · +8`, each number in
 * its side's colour), or while held the holder's company and the seconds until it comes.
 * `fogged` keeps to the holder alone (see {@link renderVillagesAboveFog}).
 */
function renderVillages(ctx: Canvas2D, villages: readonly VillageState[], cam: Camera, pixelRatio: number, drawn: (v: VillageState) => boolean = () => true, fogged = false): void {
  const font = ctx.font, align = ctx.textAlign, baseline = ctx.textBaseline;
  for (let i = 0; i < villages.length; i++) {
    const v = villages[i]!;
    if (!drawn(v)) continue;
    const p = worldToScreen(cam, v.site.pos);
    const r = worldLengthToScreen(cam, v.site.radius);
    if (fogged) {
      if (v.owner !== null) fillCircle(ctx, p.x, p.y, r, arenaFill(v.owner, null, 0));
    } else if (v.capturingSide !== null || v.owner !== null) fillCircle(ctx, p.x, p.y, r, arenaFill(v.owner, v.capturingSide, v.progress));
    const ink = v.owner === null ? '#6b6258' : teamColor(v.owner);
    sketchRing(ctx, p.x, p.y, r, { ink, alpha: 0.85, width: 1.6 * pixelRatio, seed: markSeed(7001, i), dash: [7 * pixelRatio, 4 * pixelRatio], scale: pixelRatio });
    if (v.owner !== null && !fogged) {
      const done = v.mustering !== null ? 1 : 1 - v.untilCompany / VILLAGE_PERIOD_HINT;
      ctx.strokeStyle = ink;
      ctx.lineWidth = 3 * pixelRatio;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4 * pixelRatio, -Math.PI / 2, -Math.PI / 2 + TWO_PI * Math.max(0, Math.min(1, done)));
      ctx.stroke();
    }
    if (!ctx.fillText) continue;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.font = `600 ${Math.max(10 * pixelRatio, worldLengthToScreen(cam, 3))}px Georgia, serif`;
    ctx.fillStyle = '#3a302b';
    const top = p.y - r - 7 * pixelRatio;
    ctx.fillText(v.site.name, p.x, top);
    ctx.font = `700 ${11 * pixelRatio}px system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const below = p.y + r + 6 * pixelRatio;
    if (v.owner !== null) {
      ctx.fillStyle = ink;
      const n = v.site.company[v.owner] ?? 0;
      ctx.fillText(fogged ? `+${n}` : v.contested ? `+${n} paused` : `+${n} in ${Math.ceil(v.untilCompany)}s`, p.x, below);
    } else {
      const sides = Object.keys(v.site.company).sort();
      const parts = sides.map((s) => `+${v.site.company[s]}`);
      const widths = parts.map((t) => (ctx.measureText?.(t).width ?? t.length * 7 * pixelRatio));
      const gap = 10 * pixelRatio;
      let x = p.x - (widths.reduce((a, w) => a + w, 0) + gap * (parts.length - 1)) / 2;
      ctx.textAlign = 'left';
      parts.forEach((t, k) => {
        ctx.fillStyle = teamColor(sides[k]!);
        ctx.fillText!(t, x, below);
        x += widths[k]! + gap;
      });
    }
  }
  ctx.font = font; ctx.textAlign = align; ctx.textBaseline = baseline;
}

/** The company clock's full turn on the map (the prototype's period). */
const VILLAGE_PERIOD_HINT = VILLAGE_DEFAULTS.periodSeconds;
