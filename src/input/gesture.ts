/**
 * Grab-and-go gesture recognition (spec §"Controls"). A `Gesture` consumes plain
 * pointer samples — deliberately DOM-free, so it takes a world-space position and
 * a time, not a `PointerEvent` — and produces a serializable `MoveOrder` when a
 * drag commits. The app boundary (`src/app`) converts real pointer events into
 * samples and feeds them here.
 *
 * The interaction is a single-pointer state machine:
 *   idle → (down) waiting → (indicator frame) holding → (drag) dragging → (up) commit.
 * With panBeforeHold, moving past the threshold while waiting starts a pan. Otherwise
 * a press goes straight to holding. A double-tap always skips the wait.
 * While holding, a selection ring grows with the held time (hold-time =
 * detachment size); the first drag locks that radius and begins routing, and the
 * finger's path is recorded (distance-thinned) as the drawn route; release sends
 * the grabbed dots to the release point, where the route ends. A ring held until
 * it is full takes every company it touches whole. A held ring rides with the unit the
 * press landed on, so a company on the march does not walk out of it. A second quick press
 * selects the whole army. Release to move to that point or drag to draw a route.
 */

import type { ParticipantId } from '../core/matchdef';
import { distance } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import type { MoveOrder, Selection } from './order';
import { COMPANY_LINK } from './hit-unit';
import type { Company, UnitFollower } from './hit-unit';
import { NEAREST_CURVE, NEAREST_TICKS, nearestCount } from './nearest-grab';
import type { NearestRanking } from './nearest-grab';

export type PointerPhase = 'down' | 'move' | 'up';

/** A single pointer event reduced to plain data (position already in world space). */
export interface PointerSample {
  phase: PointerPhase;
  /** Owned unit hit at press time, when precise selection is available. */
  unit?: { id: number; radius: number };
  pos: Vec2;
  /**
   * Where a drag's route point goes when it is not under the pointer (a touch drag aims
   * above the thumb). Holds, taps and the hold-to-drag threshold still read `pos`; the
   * recorded stroke, its start included, is shifted by `aim - pos`, so its shape and
   * bends are the finger's own. Absent means `pos`.
   */
  aim?: Vec2;
  /**
   * A touch press (read on `down`): for its first {@link SQUAD_SECONDS} it takes only the
   * squad under the finger, so a quick press can split a block at fit zoom. Absent for a
   * mouse or pen, whose ring grows from the instant of the press.
   */
  touch?: true;
  /**
   * Seconds on a single monotonic clock shared with the app's render loop. The
   * app stamps this from `performance.now() / 1000` — not `event.timeStamp`, whose
   * origin differs across browsers — so every gesture time shares one origin.
   */
  time: number;
}

export interface GestureOptions {
  /** Route drags to the camera until the first frame that draws the selection. */
  panBeforeHold?: boolean;
  /** Ring radius at the instant of press — a floor so a quick flick still grabs. */
  minGrabRadius?: number;
  /** World units the ring grows per second held before the drag begins. */
  ringGrowthRate?: number;
  /** Maximum ring radius, however long the press is held. */
  maxGrabRadius?: number;
  /** World distance the finger must travel to turn a hold into a routing drag. */
  moveThreshold?: number;
  /** Max seconds between two taps for them to count as a double-tap. */
  doubleTapWindow?: number;
  /** Max world distance between two taps for them to count as a double-tap. */
  doubleTapRadius?: number;
  /** Max seconds a press may last to still register as a tap (vs a hold). */
  tapMaxDuration?: number;
  /** Minimum world distance between recorded path waypoints (thins the stroke). */
  pathSampleSpacing?: number;
}

const SELECTION_DELAY = 0.2;

const DEFAULTS = {
  minGrabRadius: 3,
  ringGrowthRate: 15,
  maxGrabRadius: 24,
  moveThreshold: 2,
  doubleTapWindow: 0.45,
  doubleTapRadius: 5,
  tapMaxDuration: 0.3,
  pathSampleSpacing: 3,
} as const;

/** A snapshot of the in-progress gesture for the renderer to draw. */
export interface GesturePreview {
  active: boolean;
  /** Exact unit selected before a hold expands into a radius grab. */
  unitId?: number;
  kind: 'radius' | 'all';
  center: Vec2 | null;
  radius: number;
  /** The in-progress drawn route out to the live finger; empty unless dragging. */
  path: Vec2[];
  /** Where the route preview line starts (the route's real start: the ring, or the press point when the ring rode off with a marching unit) when the route is aimed off the finger; absent otherwise. */
  from?: Vec2;
  /**
   * The dots the gesture takes: those frozen when the drag began, the full ring's companies,
   * or, while a ring is still growing, the dots it would take now. Absent without a picker.
   */
  ids?: number[];
  /** An explicit selection, ready before the pointer goes down and independent of the press location. */
  fixed?: true;
  /**
   * A nearest-first hold (see {@link Gesture.setNearest}): how many it takes, how many it
   * can take ("all"), and the indicator's ticks below that. Absent for every other grab.
   */
  nearest?: { count: number; total: number; ticks: number[] };
}

/** Ranks, at a press, the units a nearest-first hold takes (see {@link Gesture.setNearest}). */
export type NearestRanker = (press: Vec2) => NearestRanking;

const UNIT_HOLD_DELAY = 0.35;
/**
 * Seconds a touch press takes only the squad under the finger before its ring starts to
 * grow. At a phone's fit zoom the ring otherwise grows so fast in world units that even a
 * 60 ms tap-and-drag took 33 of a 36-dot block.
 */
export const SQUAD_SECONDS = 0.15;
/** The squad a quick touch press takes: the dots within a company's link of the press (world units). */
const SQUAD_RADIUS = COMPANY_LINK;

/** The ids of the dots in a ring at the moment it is called. */
export type RingPicker = (center: Vec2, radius: number) => number[];
/** The closest grabbable formation within `reach` world units of a point (centre, enclosing radius, ids), or null. */
export type SnapPicker = (point: Vec2, reach: number) => { center: Vec2; radius: number; ids: number[] } | null;

/** The companies a full ring touches, as one selection, or null when it holds no one. */
export type CompanyPicker = (center: Vec2, radius: number) => Company | null;

/** How far (CSS pixels) a ring that caught no one looks for the nearest group to snap onto. */
const SNAP_REACH_PX = 30;
/** The full ring's radius on screen (CSS pixels), whatever the zoom. */
const FULL_RING_PX = 110;
/** Seconds of holding for the ring to grow from its floor to full. */
const RING_FULL_SECONDS = 1;

type Phase = 'idle' | 'waiting' | 'panning' | 'holding' | 'dragging';

export class Gesture {
  private readonly owner: ParticipantId;
  private readonly minGrabRadius: number;
  private ringGrowthRate: number;
  private maxGrabRadius: number;
  private moveThreshold: number;
  private doubleTapDistanceScale = 1;
  private readonly doubleTapWindow: number;
  private readonly doubleTapRadius: number;
  private readonly tapMaxDuration: number;
  private readonly pathSampleSpacing: number;

  private phase: Phase = 'idle';
  private startPos: Vec2 = { x: 0, y: 0 };
  private readonly panBeforeHold: boolean;
  private downTime = 0;
  private startTime = 0;
  private lastSelectionFrame: number | null = null;
  private current: Vec2 = { x: 0, y: 0 };
  /** How far the drag's route is shifted off the finger (`aim - pos` when the drag began). */
  private aimShift: Vec2 = { x: 0, y: 0 };
  private lockedRadius = 0;
  private grabAll = false;
  private fixed = false;
  private unit: { id: number; radius: number } | null = null;
  /** Whether the current press is a touch (see {@link PointerSample.touch}). */
  private touch = false;
  private lockedUnitId: number | null = null;
  /** The dots in the ring when the drag began; null when there is no picker. */
  private lockedIds: number[] | null = null;
  private readonly pickRing: RingPicker | null;
  private readonly snapTo: SnapPicker | null;
  private readonly pickCompanies: CompanyPicker | null;
  /** The companies the full ring took, once it is full; undefined until then. */
  private full: Company | null | undefined = undefined;
  /** World units of {@link SNAP_REACH_PX} at the current zoom. */
  private snapReach = SNAP_REACH_PX * 0.25;
  private readonly follow: UnitFollower | null;
  /** The unit the press landed on, which the held ring rides with; null when none was near. */
  private anchor: { id: number; at: Vec2 } | null = null;
  /** How far the anchor has moved since the press, kept once it is gone. */
  private shift: Vec2 = { x: 0, y: 0 };
  /** Where the ring locked when the drag began. */
  private ringAt: Vec2 = { x: 0, y: 0 };
  /** {@link shift} when the full ring took its companies. */
  private shiftAtFull: Vec2 = { x: 0, y: 0 };
  /** The drawn route recorded since the drag began (distance-thinned). */
  private pathPoints: Vec2[] = [];
  /** The previous quick tap, for double-tap detection; null when none pending. */
  private lastTap: { pos: Vec2; time: number } | null = null;
  /** Set for the nearest-first grab (every pointer type); null keeps the ring. */
  private nearestRanker: NearestRanker | null = null;
  /** The current press's ranking while it is a nearest-first hold; null otherwise. */
  private ranking: NearestRanking | null = null;

  /**
   * With a `pickRing`, a ring drag selects the dots in the ring when the drag
   * begins (an `ids` order), so dots that walk out before release keep it.
   * Without one, the order carries the ring and grabs what is in it when applied.
   * A ring that catches no one takes the nearest formation `snapTo` finds within 30 CSS
   * pixels; one that still catches no one issues no order on release. With
   * `pickCompanies`, a ring held until it is full takes what that picker returns for it.
   * With `follow`, the held ring rides with the unit nearest the press (within the snap reach).
   */
  constructor(owner: ParticipantId, options: GestureOptions = {}, pickRing: RingPicker | null = null, snapTo: SnapPicker | null = null, pickCompanies: CompanyPicker | null = null, follow: UnitFollower | null = null) {
    this.owner = owner;
    this.panBeforeHold = options.panBeforeHold ?? false;
    this.follow = follow;
    this.pickRing = pickRing;
    this.snapTo = snapTo;
    this.pickCompanies = pickCompanies;
    this.minGrabRadius = options.minGrabRadius ?? DEFAULTS.minGrabRadius;
    this.ringGrowthRate = options.ringGrowthRate ?? DEFAULTS.ringGrowthRate;
    this.maxGrabRadius = options.maxGrabRadius ?? DEFAULTS.maxGrabRadius;
    this.moveThreshold = options.moveThreshold ?? DEFAULTS.moveThreshold;
    this.doubleTapWindow = options.doubleTapWindow ?? DEFAULTS.doubleTapWindow;
    this.doubleTapRadius = options.doubleTapRadius ?? DEFAULTS.doubleTapRadius;
    this.tapMaxDuration = options.tapMaxDuration ?? DEFAULTS.tapMaxDuration;
    this.pathSampleSpacing = options.pathSampleSpacing ?? DEFAULTS.pathSampleSpacing;
  }

  /** Keep physical touch slop and the full ring the same size on screen when the view zooms. Set before a press. */
  setScreenScale(worldUnitsPerCssPixel: number): void {
    this.maxGrabRadius = Math.max(this.minGrabRadius, FULL_RING_PX * worldUnitsPerCssPixel);
    this.ringGrowthRate = (this.maxGrabRadius - this.minGrabRadius) / RING_FULL_SECONDS;
    this.moveThreshold = 8 * worldUnitsPerCssPixel;
    this.snapReach = SNAP_REACH_PX * worldUnitsPerCssPixel;
    this.doubleTapDistanceScale = 24 * worldUnitsPerCssPixel / this.doubleTapRadius;
  }

  /**
   * Turn the nearest-first grab on (a ranker) or off (null). While on, every press (touch, mouse or
   * pen) that is not a grab-all takes the units `ranker` ranks, nearest first, growing with the hold
   * ({@link nearestCount}) instead of a ring. Set before a press.
   */
  setNearest(ranker: NearestRanker | null): void {
    this.nearestRanker = ranker;
  }

  /** Prepare an exact group for the next tap or stroke, without a growing hold. */
  selectIds(ids: readonly number[]): void {
    this.cancel();
    if (ids.length === 0) return;
    this.lockedIds = [...ids];
    this.fixed = true;
  }

  get hasFixedSelection(): boolean { return this.fixed; }

  /** Feed one pointer sample; returns a committed order on a drag release, else null. */
  handle(sample: PointerSample): MoveOrder | null {
    if (sample.phase === 'down') {
      this.onDown(sample);
      return null;
    }
    if (sample.phase === 'move') {
      this.onMove(sample);
      return null;
    }
    return this.onUp(sample);
  }

  private onDown(sample: PointerSample): void {
    const isDoubleTap =
      this.lastTap !== null &&
      sample.time - this.lastTap.time <= this.doubleTapWindow &&
      distance(sample.pos, this.lastTap.pos) <= this.doubleTapRadius * this.doubleTapDistanceScale;
    this.grabAll = isDoubleTap;
    const pick = !this.grabAll && !this.fixed;
    this.unit = pick && sample.unit ? { ...sample.unit } : null;
    this.touch = sample.touch === true;
    this.lockedUnitId = null;
    this.lastTap = null;
    this.phase = this.panBeforeHold && pick ? 'waiting' : 'holding';
    this.downTime = sample.time;
    this.lastSelectionFrame = null;
    this.startPos = { x: sample.pos.x, y: sample.pos.y };
    this.startTime = sample.time;
    this.current = { x: sample.pos.x, y: sample.pos.y };
    const anchorId = !pick || this.follow === null ? null : this.unit?.id ?? this.follow.nearest(this.startPos, this.snapReach);
    const at = anchorId === null ? null : this.follow!.position(anchorId);
    this.anchor = anchorId !== null && at !== null ? { id: anchorId, at } : null;
    this.shift = { x: 0, y: 0 };
    this.ranking = pick && this.nearestRanker !== null ? this.nearestRanker({ ...this.startPos }) : null;
    if (this.ranking !== null) {
      // A nearest-first hold neither picks the single pressed unit nor rides with one.
      this.unit = null;
      this.anchor = null;
    }
  }

  private onMove(sample: PointerSample): void {
    if (this.phase === 'waiting') {
      if (distance(sample.pos, this.startPos) > this.moveThreshold) this.phase = 'panning';
      return;
    }
    if (this.phase === 'idle' || this.phase === 'panning') return;
    this.current = aimOf(sample);
    if (this.phase === 'holding') {
      if (distance(sample.pos, this.startPos) <= this.moveThreshold) return;
      // The drag begins: lock the ring where it now stands and start the route at the grab anchor.
      const press = { x: this.startPos.x, y: this.startPos.y };
      this.ringAt = this.ringCenter();
      const ridden = this.shift.x !== 0 || this.shift.y !== 0;
      if (this.fixed || this.ranking !== null) {
        this.lockedIds ??= this.nearestIds(this.lastSelectionFrame ?? sample.time);
        this.lockedRadius = 0;
        this.phase = 'dragging';
        this.aimShift = { x: this.current.x - sample.pos.x, y: this.current.y - sample.pos.y };
        this.pathPoints = [{ x: this.startPos.x + this.aimShift.x, y: this.startPos.y + this.aimShift.y }];
        this.recordPath();
        return;
      }
      this.lockedUnitId = this.singleUnitAt(sample.time);
      this.lockedRadius = this.lockedUnitId !== null ? this.unit!.radius : this.grownRadius(sample.time);
      const full = this.fullAt(sample.time);
      if (full !== null) {
        // A full ring takes the companies it touches whole.
        this.ringAt = this.fullCenter(full);
        this.lockedRadius = full.radius;
        this.lockedIds = [...full.ids];
      } else if (!this.grabAll && this.lockedUnitId === null && this.pickRing !== null) {
        this.lockedIds = this.pickRing({ x: this.ringAt.x, y: this.ringAt.y }, this.lockedRadius);
        const reach = this.snapReach + this.lockedRadius;
        const snap = this.lockedIds.length > 0 ? null : this.inSquadWindow(sample.time) ? this.nearestSquad(this.ringAt, reach) : this.snapTo?.(this.ringAt, reach);
        if (snap) {
          // A near miss: the ring takes the closest formation whole.
          this.ringAt = { x: snap.center.x, y: snap.center.y };
          this.lockedRadius = snap.radius;
          this.lockedIds = [...snap.ids];
        }
      }
      // The route starts where the ring locked, unless the ring rode off with a marching unit:
      // then it starts under the finger, so the stroke is not bent back to where the finger was.
      this.startPos = ridden ? press : { x: this.ringAt.x, y: this.ringAt.y };
      this.phase = 'dragging';
      // An aimed drag shifts its whole stroke, start included, so lifting the aim off the finger bends nothing.
      this.aimShift = { x: this.current.x - sample.pos.x, y: this.current.y - sample.pos.y };
      this.pathPoints = [{ x: this.startPos.x + this.aimShift.x, y: this.startPos.y + this.aimShift.y }];
    }
    this.recordPath();
  }

  /** Distance-thin the drawn stroke: record a waypoint only once the finger has travelled at least a sample's spacing from the last recorded point. */
  private recordPath(): void {
    const last = this.pathPoints[this.pathPoints.length - 1]!;
    if (distance(this.current, last) >= this.pathSampleSpacing) {
      this.pathPoints.push({ x: this.current.x, y: this.current.y });
    }
  }

  /** Keep the press order while skipping troops that can no longer take orders. */
  private nearestIds(time: number): number[] {
    const ranking = this.ranking!;
    const count = nearestCount(ranking, time - this.startTime, NEAREST_CURVE);
    const ids: number[] = [];
    for (const id of ranking.ids) {
      if (ids.length === count) break;
      if (this.follow?.position(id) !== null) ids.push(id);
    }
    return ids;
  }

  /** Only troops that still take orders count towards the meter. */
  private nearestView(ids: readonly number[]): { count: number; total: number; ticks: number[] } {
    const standing = (group: readonly number[]) => this.follow === null ? group.length : group.filter(id => this.follow!.position(id) !== null).length;
    const total = standing(this.ranking!.ids);
    return { count: this.lockedIds === null ? ids.length : standing(ids), total, ticks: NEAREST_TICKS.filter(n => n < total) };
  }

  private onUp(sample: PointerSample): MoveOrder | null {
    if (this.phase === 'idle') return null;
    if (this.phase === 'panning') {
      this.reset();
      return null;
    }

    if (this.phase === 'dragging') {
      if (this.lockedIds !== null && this.lockedIds.length === 0) {
        // Nothing was grabbed: an order would move no one, so none is sent.
        this.reset();
        return null;
      }
      const order: MoveOrder = {
        owner: this.owner,
        selection: this.selection(),
        path: this.routeTo(aimOf(sample)),
      };
      this.reset();
      return order;
    }

    if (this.grabAll || this.fixed) {
      // A tap targets the release point, without the touch offset used for dragging.
      const order: MoveOrder = { owner: this.owner, selection: this.selection(), path: [{ x: sample.pos.x, y: sample.pos.y }] };
      this.reset();
      return order;
    }

    // A press that never dragged. If it was a quick, in-place tap, remember it so
    // a following tap-and-drag can be recognized as a double-tap grab-all.
    const wasTap =
      sample.time - this.downTime <= this.tapMaxDuration &&
      distance(sample.pos, this.startPos) <= this.moveThreshold;
    this.reset();
    if (wasTap) this.lastTap = { pos: { x: sample.pos.x, y: sample.pos.y }, time: sample.time };
    return null;
  }

  /** What a committed drag grabs: the army, the pressed unit, the dots frozen at drag start, or the ring. */
  private selection(): Selection {
    if (this.grabAll) return { kind: 'all' };
    if (this.lockedUnitId !== null) return { kind: 'ids', ids: [this.lockedUnitId] };
    if (this.lockedIds !== null) return { kind: 'ids', ids: this.lockedIds };
    return { kind: 'radius', center: { x: this.ringAt.x, y: this.ringAt.y }, radius: this.lockedRadius };
  }

  /** Discard any in-progress interaction and pending tap (e.g. a cancelled pointer). */
  cancel(): void {
    this.reset();
    this.lastTap = null;
  }

  /** Once a drag starts before the indicator, the camera owns it until release. */
  get panning(): boolean { return this.phase === 'panning'; }

  /** Only the frame drawing the indicator may turn a pending press into an order gesture. */
  previewForFrame(now: number): GesturePreview {
    if (this.phase === 'waiting' && now >= this.downTime + SELECTION_DELAY) {
      this.phase = 'holding';
      this.startTime = now;
    }
    if (this.phase === 'holding') this.lastSelectionFrame = now;
    return this.preview(now);
  }

  /** The in-progress selection to draw at time `now` (radius grows while holding). */
  preview(now: number): GesturePreview {
    if (!this.fixed && this.phase !== 'holding' && this.phase !== 'dragging') {
      return { active: false, kind: 'radius', center: null, radius: 0, path: [] };
    }
    const kind = this.grabAll ? 'all' : 'radius';
    const unitId = this.phase === 'dragging' ? this.lockedUnitId : this.singleUnitAt(now);
    const unitPreview = unitId !== null ? { unitId } : {};
    if (this.fixed || this.ranking !== null) {
      const ids = this.lockedIds ?? this.nearestIds(now);
      return {
        active: true,
        kind,
        center: this.phase === 'idle' ? null : { ...this.startPos },
        radius: 0,
        path: this.phase === 'dragging' ? this.routeTo(this.current) : [],
        ...(this.phase === 'dragging' && (this.aimShift.x !== 0 || this.aimShift.y !== 0) ? { from: { x: this.startPos.x, y: this.startPos.y } } : {}),
        ids: [...ids],
        ...(this.fixed ? { fixed: true as const } : { nearest: this.nearestView(ids) }),
      };
    }
    if (this.phase === 'dragging') {
      return {
        active: true,
        ...unitPreview,
        ...(this.lockedIds !== null ? { ids: [...this.lockedIds] } : {}),
        kind,
        center: { x: this.ringAt.x, y: this.ringAt.y },
        radius: this.lockedRadius,
        path: this.routeTo(this.current),
        ...(this.aimShift.x !== 0 || this.aimShift.y !== 0 ? { from: { x: this.startPos.x, y: this.startPos.y } } : {}),
      };
    }
    const full = this.fullAt(now);
    if (full !== null) return { active: true, kind, center: this.fullCenter(full), radius: full.radius, path: [], ids: [...full.ids] };
    const center = this.ringCenter();
    const radius = unitId !== null ? this.unit!.radius : this.grownRadius(now);
    const growing = !this.grabAll && unitId === null && this.pickRing !== null ? { ids: this.pickRing(center, radius) } : {};
    return { active: true, ...unitPreview, ...growing, kind, center, radius, path: [] };
  }

  /**
   * The recorded stroke copied, with `endpoint` appended unless it already equals
   * the last recorded point — so the route always terminates exactly at the
   * finger, regardless of distance-thinning. Only called while dragging, so
   * `pathPoints` always holds at least the grab anchor.
   */
  private routeTo(endpoint: Vec2): Vec2[] {
    const route = this.pathPoints.map((p) => ({ x: p.x, y: p.y }));
    const last = route[route.length - 1]!;
    if (last.x !== endpoint.x || last.y !== endpoint.y) {
      route.push({ x: endpoint.x, y: endpoint.y });
    }
    return route;
  }

  /** Whether a touch press is still young enough to take only the squad under the finger. */
  private inSquadWindow(time: number): boolean {
    return this.touch && this.unit === null && time - this.startTime < SQUAD_SECONDS;
  }

  /** The squad round the closest grabbable unit within `reach` of `point`, or null. */
  private nearestSquad(point: Vec2, reach: number): { center: Vec2; radius: number; ids: number[] } | null {
    if (this.follow === null || this.pickRing === null) return this.snapTo?.(point, reach) ?? null;
    const id = this.follow.nearest(point, reach);
    const at = id === null ? null : this.follow.position(id);
    const radius = this.squadRadius();
    return at === null ? null : { center: at, radius, ids: this.pickRing(at, radius) };
  }

  /** The squad ring's radius: {@link SQUAD_RADIUS}, within the ring's floor and its full size. */
  private squadRadius(): number {
    return Math.min(this.maxGrabRadius, Math.max(this.minGrabRadius, SQUAD_RADIUS));
  }

  /** The pressed unit's id while the press is still short enough to be a single-unit grab, else null. */
  private singleUnitAt(time: number): number | null {
    return this.unit !== null && time - this.startTime < UNIT_HOLD_DELAY ? this.unit.id : null;
  }

  /**
   * The companies a held ring takes once it has grown full, picked the first time it is
   * asked at or after that moment and kept for the rest of the press; null before then,
   * for grab-all or a single unit, without a company picker, or when the ring holds no one.
   */
  private fullAt(time: number): Company | null {
    if (this.phase !== 'holding' || this.grabAll || this.pickCompanies === null || this.singleUnitAt(time) !== null || this.inSquadWindow(time)) return null;
    if (this.full === undefined) {
      if (this.grownRadius(time) < this.maxGrabRadius) return null;
      const center = this.ringCenter();
      this.full = this.pickCompanies(center, this.maxGrabRadius);
      this.shiftAtFull = { ...this.shift };
    }
    return this.full;
  }

  /** Where the held ring stands: the press point, carried along as far as the pressed unit has moved. */
  private ringCenter(): Vec2 {
    if (this.anchor !== null) {
      const now = this.follow!.position(this.anchor.id);
      if (now !== null) this.shift = { x: now.x - this.anchor.at.x, y: now.y - this.anchor.at.y };
    }
    return { x: this.startPos.x + this.shift.x, y: this.startPos.y + this.shift.y };
  }

  /** The full ring's companies' centre, carried along as far as the pressed unit has moved since they were taken. */
  private fullCenter(full: Company): Vec2 {
    this.ringCenter();
    return { x: full.center.x + this.shift.x - this.shiftAtFull.x, y: full.center.y + this.shift.y - this.shiftAtFull.y };
  }

  /** The ring radius after holding until `time`, clamped to [min, max]. */
  private grownRadius(time: number): number {
    // A touch press holds the squad's ring for its first moments, then grows from there.
    const squad = this.touch && this.unit === null;
    const elapsed = Math.max(0, time - this.startTime - (this.unit ? UNIT_HOLD_DELAY : squad ? SQUAD_SECONDS : 0));
    const grown = (squad ? this.squadRadius() : this.minGrabRadius) + this.ringGrowthRate * elapsed;
    if (grown < this.minGrabRadius) return this.minGrabRadius;
    if (grown > this.maxGrabRadius) return this.maxGrabRadius;
    return grown;
  }

  private reset(): void {
    this.phase = 'idle';
    this.grabAll = false;
    this.fixed = false;
    this.unit = null;
    this.touch = false;
    this.lockedUnitId = null;
    this.lockedIds = null;
    this.full = undefined;
    this.anchor = null;
    this.ranking = null;
    this.pathPoints = [];
    this.aimShift = { x: 0, y: 0 };
  }
}

/** Where a sample's route point goes: its aim, or the pointer itself. */
function aimOf(sample: PointerSample): Vec2 {
  const at = sample.aim ?? sample.pos;
  return { x: at.x, y: at.y };
}
