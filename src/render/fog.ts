/**
 * Fog of war: a render-only, per-viewer visibility model over the continuous 2D
 * world. It is NOT part of the deterministic simulation — it only reads the
 * public dot, capture-point and region arrays each frame and answers "what may the local
 * player see", so it cannot affect determinism, the lockstep/replay bit-identity,
 * or the AI (which stays all-seeing). Vision is a plain circle around each of the
 * local team's dots and each capture point the local team owns, plus every region the
 * local team owns and the reach of every vantage one of its dots stands on,
 * rasterized onto a coarse world-space grid. Each cell carries a continuous current-visibility value
 * (1 in the interior, ramping to 0 across a soft edge band). Fixed maps are known, so
 * their whole ground, objectives and bases show from the first frame; only live enemies
 * need sight. Two readable states: seen (known terrain but no live enemies) and clear
 * (currently in sight, with a soft gradient at the rim).
 *
 * On a hidden map a third state comes back: hidden, ground the viewer's side has never
 * seen. Given the side's {@link SideKnowledge} (the simulation's record of what its units
 * have scouted), the fog shows exactly that knowledge, so the player sees what the
 * pathfinder and the AI know; with bare `dark` (tests) every cell once in sight is remembered.
 */

import type { CapturePoint } from '../core/capture';
import type { Dot } from '../core/dot';
import type { Region } from '../core/entities';
import { pointInRegion } from '../core/flag';
import type { SideId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import { civilianStrikeTarget } from '../core/simulation';
import { KNOWLEDGE_CELL, SCOUT_RADIUS } from '../core/knowledge';
import type { SideKnowledge } from '../core/knowledge';

/** The fog state of a point: never seen (dark fog only), known ground out of sight, or currently in sight. */
export type FogState = 'hidden' | 'seen' | 'clear';

export interface FogFieldOptions {
  /** World rectangle the grid spans (world units). */
  world: { width: number; height: number };
  /**
   * The viewer's side (an alliance), not an individual controller: vision keys on
   * `dot.side`, so every same-side dot — any allied participant's — grants shared
   * vision, and every point the side owns does too.
   */
  localTeam: SideId;
  /** Sight radius around each friendly dot, in world units; a placeholder dial. */
  visionRadius?: number;
  /** Grid cell size in world units; a placeholder dial (finer = smoother fog). */
  cellSize?: number;
  /** Width of the soft fade band at the outer edge of a vision circle, in world units. */
  edgeSoftness?: number;
  /** Ground starts unseen and is remembered once seen. */
  dark?: boolean;
  /** The viewer side's scouted ground on a hidden map (implies `dark`); `null` or absent on a known map. */
  knowledge?: SideKnowledge | null;
}

/**
 * Sight radius around each friendly dot, in world units; a placeholder dial. Sized
 * to see across the map's short axis from the centre lane (world height is ~48, so
 * a lane unit reaches both edges). Horizontal fog toward the enemy side is
 * unaffected — the map is far wider than this radius.
 */
export const FOG_VISION_RADIUS = SCOUT_RADIUS;
/** How near one of the viewer's dots must be to see an enemy in concealed ground (world units). */
export const CONCEAL_REVEAL = 8;
/** Fog grid cell size in world units; a placeholder dial. */
export const FOG_CELL_SIZE = KNOWLEDGE_CELL;
/** Width of the soft edge band where a vision circle fades out, in world units; a dial. */
export const FOG_EDGE_SOFTNESS = 7;

export class FogField {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  private readonly localTeam: SideId;
  private readonly visionRadius: number;
  private readonly edgeSoftness: number;
  /** Per-cell current-visibility in [0, 1] — recomputed each `update` (1 = fully in sight). */
  private readonly visibility: Float32Array;
  /** Sticky per-cell "ever seen" flag; all 1 unless the fog is dark. */
  private readonly explored: Uint8Array;
  /** Whether ground starts unseen. */
  readonly dark: boolean;
  /** The simulation's knowledge the explored cells are, when given. */
  private readonly knowledge: SideKnowledge | null;
  /** Ids of the vantage regions one of the local team's dots stood in at the last `update`. */
  private readonly inUse = new Set<string>();
  /** The local team's dots at the last `update`, kept to save an allocation a frame. */
  private readonly own: Dot[] = [];
  /** Concealing regions from the last update (see `Region.concealed`). */
  private concealed: readonly Region[] = [];
  private readonly civilianAttackers = new Set<number>();
  /** The world's extent; beyond it an arriving column is not on the field yet. */
  readonly bounds: { readonly width: number; readonly height: number };

  constructor(options: FogFieldOptions) {
    this.bounds = { width: options.world.width, height: options.world.height };
    this.localTeam = options.localTeam;
    this.visionRadius = options.visionRadius ?? FOG_VISION_RADIUS;
    this.cellSize = options.cellSize ?? options.knowledge?.cellSize ?? FOG_CELL_SIZE;
    this.edgeSoftness = options.edgeSoftness ?? FOG_EDGE_SOFTNESS;
    this.cols = Math.max(1, Math.ceil(options.world.width / this.cellSize));
    this.rows = Math.max(1, Math.ceil(options.world.height / this.cellSize));
    this.visibility = new Float32Array(this.cols * this.rows);
    this.knowledge = options.knowledge ?? null;
    this.dark = options.dark === true || this.knowledge !== null;
    if (this.knowledge !== null && (this.knowledge.cols !== this.cols || this.knowledge.rows !== this.rows)) {
      throw new Error('fog and knowledge grids differ');
    }
    this.explored = this.knowledge?.scouted ?? new Uint8Array(this.cols * this.rows).fill(this.dark ? 0 : 1);
  }

  /**
   * Recompute current vision from the live state: clear all current sight, then
   * reveal a circle around every dot belonging to the local team and around every
   * capture point the local team owns (its arena plus a vision-radius margin), every
   * region the local team owns (to its edge, fading over the soft band beyond) unless it
   * is a marker not yet shown (`marked: false`), and
   * the reach of every vantage region a local-team dot stands in, marking those
   * cells currently-visible.
   */
  update(dots: readonly Dot[], capturePoints: readonly Pick<CapturePoint, 'pos' | 'radius' | 'owner'>[] = [], regions: readonly Region[] = []): void {
    this.visibility.fill(0);
    this.inUse.clear();
    this.civilianAttackers.clear();
    this.concealed = regions.filter((r) => r.concealed === true);
    const own = this.own;
    own.length = 0;
    for (const dot of dots) if (dot.side === this.localTeam) own.push(dot);
    for (const dot of own) this.revealCircle(dot.pos, this.visionRadius);
    for (const dot of dots) {
      const strike = civilianStrikeTarget(dot);
      if (dot.side === this.localTeam || strike === undefined || strike.target.side !== this.localTeam || strike.target.hp <= 0) continue;
      // A blow is public only while the striker still touches its actual combat target.
      if (Math.hypot(strike.target.pos.x - dot.pos.x, strike.target.pos.y - dot.pos.y) > strike.reach) continue;
      this.civilianAttackers.add(dot.id);
      this.revealCircle(dot.pos, dot.radius + this.cellSize * 2);
    }
    for (const point of capturePoints) {
      if (point.owner !== this.localTeam) continue;
      this.revealCircle(point.pos, point.radius + this.visionRadius);
    }
    for (const region of regions) {
      if (region.owner === this.localTeam && region.marked !== false) this.revealRegion(region);
      if (region.vantage === undefined || !own.some((dot) => pointInRegion(dot.pos, region))) continue;
      this.inUse.add(region.id);
      if (region.vantage === 'map') this.visibility.fill(1);
      else this.revealCircle(region.pos, region.vantage);
    }
    if (this.dark && this.knowledge === null) for (let i = 0; i < this.visibility.length; i++) if (this.visibility[i]! > 0) this.explored[i] = 1;
  }

  /** How many cells the viewer's side has scouted, when the fog shows the sim's knowledge (else `null`); grows as it scouts. */
  get scoutedCount(): number | null {
    return this.knowledge?.count ?? null;
  }

  /** The sticky explored flag of every cell (1 = seen at least once), row-major. Read-only to callers. */
  get exploredCells(): Uint8Array {
    return this.explored;
  }

  /** Whether a world point has ever been seen (always, unless the fog is dark). */
  isDiscovered(point: Vec2): boolean {
    return this.explored[this.indexOf(point)] === 1;
  }

  /** Whether every cell a circle's bounding box covers has ever been seen. */
  isDiscoveredArea(center: Vec2, radius: number): boolean {
    const c0 = this.clampCol(Math.floor((center.x - radius) / this.cellSize));
    const c1 = this.clampCol(Math.floor((center.x + radius) / this.cellSize));
    const r0 = this.clampRow(Math.floor((center.y - radius) / this.cellSize));
    const r1 = this.clampRow(Math.floor((center.y + radius) / this.cellSize));
    for (let row = r0; row <= r1; row++) for (let col = c0; col <= c1; col++) if (this.explored[row * this.cols + col] === 0) return false;
    return true;
  }

  /** The current visibility of every cell in [0, 1], row-major (`row * cols + col`). Read-only to callers. */
  get visibilityCells(): Float32Array {
    return this.visibility;
  }

  /** Ids of the vantage regions in use — one of the local team's dots stood in each at the last `update`. */
  get activeVantages(): ReadonlySet<string> {
    return this.inUse;
  }

  /**
   * Whether a dot should be drawn for the local player: own dots always, wild animals
   * anywhere (game is part of the lie of the land), enemies only if in sight.
   */
  shouldRender(dot: Dot): boolean {
    if (!this.onField(dot.pos)) return false;
    if (dot.side === this.localTeam) return true;
    if (this.civilianAttackers.has(dot.id)) return true;
    if (dot.wild === true) return true;
    if (this.visibilityAtPoint(dot.pos) <= 0) return false;
    return !this.concealed.some((r) => pointInRegion(dot.pos, r)) || this.own.some((d) => Math.hypot(d.pos.x - dot.pos.x, d.pos.y - dot.pos.y) <= CONCEAL_REVEAL);
  }

  /** Whether a point is on the field: an arriving column beyond the edge is drawn only once it crosses it. */
  onField(p: Vec2): boolean {
    return p.x >= 0 && p.y >= 0 && p.x <= this.bounds.width && p.y <= this.bounds.height;
  }

  /** The current-visibility of a world point in [0, 1]: 1 fully in sight, ramping to 0 at the rim. */
  visibilityAtPoint(point: Vec2): number {
    return this.visibility[this.indexOf(point)]!;
  }

  /** The fog state at a world point. */
  stateAtPoint(point: Vec2): FogState {
    if (this.visibilityAtPoint(point) > 0) return 'clear';
    return this.isDiscovered(point) ? 'seen' : 'hidden';
  }

  private revealCircle(center: Vec2, radius: number): void {
    const minCol = this.clampCol(Math.floor((center.x - radius) / this.cellSize));
    const maxCol = this.clampCol(Math.floor((center.x + radius) / this.cellSize));
    const minRow = this.clampRow(Math.floor((center.y - radius) / this.cellSize));
    const maxRow = this.clampRow(Math.floor((center.y + radius) / this.cellSize));
    const visibility = this.visibility;
    const cols = this.cols;
    const cell = this.cellSize;
    const soft = this.edgeSoftness;
    const radiusSq = radius * radius;
    // Inside this distance a cell is in full sight, so no square root is needed.
    const inner = soft > 0 ? radius - soft : radius;
    const innerSq = inner > 0 ? inner * inner : -1;
    for (let row = minRow; row <= maxRow; row++) {
      const dy = (row + 0.5) * cell - center.y;
      const dySq = dy * dy;
      if (dySq > radiusSq) continue;
      const base = row * cols;
      for (let col = minCol; col <= maxCol; col++) {
        const i = base + col;
        // A cell already in full sight (most of a massed army's) cannot be raised.
        if (visibility[i] === 1) continue;
        const dx = (col + 0.5) * cell - center.x;
        const distSq = dx * dx + dySq;
        if (distSq > radiusSq) continue;
        // Full sight in the interior, ramping linearly to 0 across the outer
        // `edgeSoftness` band, so the vision rim reads as a gradient not a hard step.
        const v = distSq <= innerSq ? 1 : soft > 0 ? Math.min(1, (radius - Math.sqrt(distSq)) / soft) : 1;
        if (v > visibility[i]!) visibility[i] = v;
      }
    }
  }

  /** Reveal a region's whole area, fading to nothing over the soft edge band outside it. */
  private revealRegion(region: Region): void {
    const halfW = region.shape === 'circle' ? region.radius : region.width / 2;
    const halfH = region.shape === 'circle' ? region.radius : region.height / 2;
    const minCol = this.clampCol(Math.floor((region.pos.x - halfW - this.edgeSoftness) / this.cellSize));
    const maxCol = this.clampCol(Math.floor((region.pos.x + halfW + this.edgeSoftness) / this.cellSize));
    const minRow = this.clampRow(Math.floor((region.pos.y - halfH - this.edgeSoftness) / this.cellSize));
    const maxRow = this.clampRow(Math.floor((region.pos.y + halfH + this.edgeSoftness) / this.cellSize));
    const visibility = this.visibility;
    for (let row = minRow; row <= maxRow; row++) {
      const dy = (row + 0.5) * this.cellSize - region.pos.y;
      for (let col = minCol; col <= maxCol; col++) {
        if (visibility[row * this.cols + col] === 1) continue;
        const dx = (col + 0.5) * this.cellSize - region.pos.x;
        const ox = Math.max(0, Math.abs(dx) - halfW);
        const oy = Math.max(0, Math.abs(dy) - halfH);
        const outside =
          region.shape === 'circle'
            ? Math.max(0, Math.sqrt(dx * dx + dy * dy) - region.radius)
            : Math.sqrt(ox * ox + oy * oy);
        if (outside >= this.edgeSoftness && outside > 0) continue;
        const v = this.edgeSoftness > 0 ? Math.min(1, (this.edgeSoftness - outside) / this.edgeSoftness) : 1;
        const i = row * this.cols + col;
        if (v > this.visibility[i]!) this.visibility[i] = v;
      }
    }
  }

  private indexOf(point: Vec2): number {
    return this.clampRow(Math.floor(point.y / this.cellSize)) * this.cols + this.clampCol(Math.floor(point.x / this.cellSize));
  }

  private clampCol(col: number): number {
    return Math.max(0, Math.min(this.cols - 1, col));
  }

  private clampRow(row: number): number {
    return Math.max(0, Math.min(this.rows - 1, row));
  }
}
