/**
 * The AI's read-only snapshot of the board. `BoardView` is plain, copied-out data
 * (rule `requires` metadata and the immutable `navGrid` are shared references —
 * the sim replaces it, never mutates it, when a `setObstacles` effect changes the ground) — never a live mutable `Simulation` handle — so the AI can only read,
 * and tests can build fixtures without a whole simulation. It carries the full
 * perceivable state (the approved "AI sees everything", TRANSCRIPT R1-Q5): the
 * living dots with their motion, the capture points, each team's pool / spawn
 * anchor / queued respawns, the world bounds and time limit, and the obstacles.
 */

import type { Simulation } from '../core/simulation';
import { footprintBoundingRadius } from '../core/footprint';
import type { SideId } from '../core/matchdef';
import type { ObjectiveBoard } from '../core/objective';
import type { Vec2 } from '../core/vec2';
import type { NavGrid } from '../core/navgrid';
import type { KnownGround } from './scouting';

/** One escort cart as the AI sees it: identity, live world position, and the side escorting it. */
export interface PayloadView {
  id: string;
  pos: Vec2;
  /** Contact radius used to keep the clearing force close to the moving objective. */
  radius?: number;
  /** The escorting side — the AI drives its army onto the cart to advance it (escort) or contest it (deny). */
  side: SideId;
}

/** One capture-the-flag flag as the AI sees it: identity, live position, defender, delivery, and carry state. */
export interface FlagView {
  id: string;
  pos: Vec2;
  /** The defending side — only an enemy of this side may carry it, so an enemy fetches it. */
  side: SideId;
  /** The region an enemy carrier delivers the flag to for a capture (the AI's deliver target). */
  goalRegionId: string;
  /** The dot id carrying the flag, or `null` while it rests at home or lies dropped. */
  carrier: number | null;
  /**
   * Whether the flag rests safely at its base — no carrier and its return timer at
   * rest. `false` means it is away (an enemy is carrying it, or it lies dropped in
   * the field), which is what the flag brain reacts to defensively.
   */
  atHome: boolean;
}

/** One trigger / goal region as the AI sees it: identity and centre (where a carrier delivers a flag). */
export interface RegionView {
  id: string;
  pos: Vec2;
}

/** One dot as the AI sees it: identity, side, health, and its current motion. */
export interface DotView {
  id: number;
  /** The dot's side (the AI's binary "us vs. them" is generalized in a later slice). */
  team: SideId;
  pos: Vec2;
  hp: number;
  /** Current velocity — lets the AI tell a moving dot from a stalled one. */
  vel: Vec2;
  /** Where the dot is steering, or `null` when holding. */
  target: Vec2 | null;
  /** Upcoming waypoints after `target`. */
  waypoints: Vec2[];
  /** Whether the dot has reached the end of its route and is holding its post. */
  arrived: boolean;
  /** Whether the dot is marching a scripted route (it takes no orders until it arrives). */
  scripted?: boolean;
  /** Whether the dot guards a post (it never takes orders). */
  guard?: boolean;
  /** Whether the dot is a civilian (not a fighter; it never takes orders). */
  civilian?: boolean;
  /** Whether a village raised the dot. */
  villager?: boolean;
}

/** One village as the AI sees it. */
export interface VillageView {
  id: string;
  pos: Vec2;
  radius: number;
  owner: SideId | null;
  capturingSide: SideId | null;
  progress: number;
  untilCompany: number;
  contested: boolean;
  /** Men per company, by holding side. */
  company: Record<SideId, number>;
  /** It has changed hands, so every side knows where it is and who holds it. */
  revealed: boolean;
}

/** One capture point as the AI sees it: geometry, controller, and capture clock. */
export interface PointView {
  pos: Vec2;
  radius: number;
  owner: SideId | null;
  capturingSide: SideId | null;
  captureProgress: number;
  /**
   * The rule fields the AI needs to plan objectives (spec §1.6). Always populated by
   * {@link buildBoardView}; optional only so hand-built test fixtures that never plan
   * over objectives can omit them.
   */
  id?: string;
  capturableBy?: SideId[] | 'all';
  requires?: Record<SideId, string[]>;
}

/** A read-only snapshot of the board the AI decides from. */
export interface BoardView {
  /** Current attacker on a fixed-deployment assault course. */
  courseAttacker?: SideId;
  setupFence?: number;
  dots: DotView[];
  capturePoints: PointView[];
  /**
   * The match's side ids (ascending). Always populated by {@link buildBoardView};
   * optional only so hand-built fixtures can omit it.
   */
  sides?: SideId[];
  pool: Record<SideId, number>;
  spawn: Record<SideId, Vec2>;
  /** Reinforcements queued awaiting respawn, per side. */
  pendingRespawns: Record<SideId, number>;
  elapsed: number;
  /** Match time limit in seconds (`Infinity` when there is no buzzer). */
  timeLimit: number;
  /** Play-area bounds, or `null` when unbounded. */
  bounds: { width: number; height: number } | null;
  /** Static obstacles (copied): position and a bounding radius over the footprint. */
  obstacles: { pos: Vec2; radius: number }[];
  /**
   * The escort carts on the map (copied); always populated by {@link buildBoardView}
   * (empty when the mode has none), optional only so hand-built fixtures can omit it.
   */
  payloads?: PayloadView[];
  /**
   * The capture-the-flag flags on the map (copied); always populated by {@link buildBoardView}
   * (empty when the mode has none), optional only so hand-built fixtures can omit it.
   */
  flags?: FlagView[];
  /**
   * The trigger / goal regions on the map (copied); always populated by {@link buildBoardView}
   * (empty when the mode has none), optional only so hand-built fixtures can omit it.
   */
  regions?: RegionView[];
  /** The villages (prototype; empty or absent without them). */
  villages?: VillageView[];
  /** The match's navigation grid, or `null` when unrouted; an immutable shared reference. */
  navGrid: NavGrid | null;
  /**
   * On a hidden map, the ground the viewing side has scouted (the controller plans only from
   * what lies on it, see `scouting.ts`); absent on a known map or a view built for no side.
   */
  known?: KnownGround;
}

/**
 * Snapshot a live `Simulation` into a `BoardView`. Mutable state is copied out (so
 * the AI cannot reach back into the sim and a snapshot stays stable across a
 * decision); `navGrid` is passed by reference because it is immutable (a change of
 * ground builds a new one).
 */
export function buildBoardView(sim: Simulation): BoardView {
  return new BoardViewBuffer().update(sim);
}

const SNAPSHOT_SIDES = ['A', 'B'] as const;

/** Private, reusable copied state. A refresh invalidates the previous view. */
export class BoardViewBuffer {
  private readonly dotSlots: { dot: DotView; target: Vec2; waypoints: Vec2[] }[] = [];
  private readonly view: BoardView = {
    dots: [], capturePoints: [], sides: [], pool: {}, spawn: {}, pendingRespawns: {},
    elapsed: 0, timeLimit: Infinity, bounds: null, obstacles: [], payloads: [], flags: [], regions: [], villages: [], navGrid: null,
  };

  /** Refresh from the sim; given the viewing `side`, a hidden map's view carries that side's scouted ground and routing grid. */
  update(sim: Simulation, side?: SideId): BoardView {
    const view = this.view;
    view.courseAttacker = sim.courseAttacker;
    const barrier = sim.setupBarrier;
    view.setupFence = barrier?.remaining ? barrier.x : undefined;
    for (let i = 0; i < sim.dots.length; i++) {
      const source = sim.dots[i]!;
      let slot = this.dotSlots[i];
      if (slot === undefined) {
        slot = {
          dot: { id: 0, team: '', pos: { x: 0, y: 0 }, hp: 0, vel: { x: 0, y: 0 },
            target: null, waypoints: [], arrived: false, scripted: false, guard: false, civilian: false },
          target: { x: 0, y: 0 }, waypoints: [],
        };
        this.dotSlots.push(slot);
      }
      const d = slot.dot;
      d.id = source.id;
      d.team = source.side;
      copyPosition(d.pos, source.pos);
      d.hp = source.hp;
      copyPosition(d.vel, source.vel);
      if (source.target === null) d.target = null;
      else {
        copyPosition(slot.target, source.target);
        d.target = slot.target;
      }
      for (let k = 0; k < source.waypoints.length; k++) {
        const w = slot.waypoints[k] ?? (slot.waypoints[k] = { x: 0, y: 0 });
        copyPosition(w, source.waypoints[k]!);
        d.waypoints[k] = w;
      }
      d.waypoints.length = source.waypoints.length;
      d.arrived = source.arrived;
      d.scripted = source.scripted === true;
      d.guard = source.guard !== undefined;
      d.civilian = source.role === 'civilian';
      d.villager = sim.villages.length > 0 && sim.isVillager(source.id);
      view.dots[i] = d;
    }
    view.dots.length = sim.dots.length;
    for (let i = 0; i < sim.capturePoints.length; i++) {
      const source = sim.capturePoints[i]!;
      const p = view.capturePoints[i] ?? (view.capturePoints[i] = {
        pos: { x: 0, y: 0 }, radius: 0, owner: null, capturingSide: null, captureProgress: 0,
        id: '', capturableBy: [], requires: {},
      });
      copyPosition(p.pos, source.pos);
      p.radius = source.radius;
      p.owner = source.owner;
      p.capturingSide = source.capturingSide;
      p.captureProgress = source.captureProgress;
      p.id = source.id;
      p.capturableBy = source.capturableBy === 'all' ? 'all' : [...source.capturableBy];
      p.requires = source.requires;
    }
    view.capturePoints.length = sim.capturePoints.length;
    view.sides = sim.getSides();
    for (const side of SNAPSHOT_SIDES) {
      view.pool[side] = sim.getPool(side);
      view.spawn[side] = sim.getSpawn(side);
      view.pendingRespawns[side] = sim.getPendingRespawns(side);
    }
    view.elapsed = sim.getElapsed();
    view.timeLimit = sim.getTimeLimit();
    view.bounds = sim.getBounds();
    for (let i = 0; i < sim.obstacles.length; i++) {
      const source = sim.obstacles[i]!;
      const o = view.obstacles[i] ?? (view.obstacles[i] = { pos: { x: 0, y: 0 }, radius: 0 });
      copyPosition(o.pos, source.pos);
      o.radius = footprintBoundingRadius(source.footprint);
    }
    view.obstacles.length = sim.obstacles.length;
    const payloads = view.payloads!;
    for (let i = 0; i < sim.payloads.length; i++) {
      const source = sim.payloads[i]!;
      const p = payloads[i] ?? (payloads[i] = { id: '', pos: { x: 0, y: 0 }, radius: 0, side: '' });
      p.id = source.id;
      copyPosition(p.pos, source.pos);
      p.radius = source.radius;
      p.side = source.side;
    }
    payloads.length = sim.payloads.length;
    const flags = view.flags!;
    for (let i = 0; i < sim.flags.length; i++) {
      const source = sim.flags[i]!;
      const f = flags[i] ?? (flags[i] = { id: '', pos: { x: 0, y: 0 }, side: '', goalRegionId: '', carrier: null, atHome: true });
      f.id = source.id;
      copyPosition(f.pos, source.pos);
      f.side = source.side;
      f.goalRegionId = source.goalRegionId;
      f.carrier = source.carrier;
      f.atHome = source.carrier === null && source.returnTimer === 0;
    }
    flags.length = sim.flags.length;
    const regions = view.regions!;
    for (let i = 0; i < sim.regions.length; i++) {
      const source = sim.regions[i]!;
      const r = regions[i] ?? (regions[i] = { id: '', pos: { x: 0, y: 0 } });
      r.id = source.id;
      copyPosition(r.pos, source.pos);
    }
    regions.length = sim.regions.length;
    const villages = view.villages!;
    for (let i = 0; i < sim.villages.length; i++) {
      const source = sim.villages[i]!;
      const v = villages[i] ?? (villages[i] = { id: '', pos: { x: 0, y: 0 }, radius: 0, owner: null, capturingSide: null, progress: 0, untilCompany: 0, contested: false, company: {}, revealed: false });
      v.id = source.site.id;
      copyPosition(v.pos, source.site.pos);
      v.radius = source.site.radius;
      v.owner = source.owner;
      v.capturingSide = source.capturingSide;
      v.progress = source.progress;
      v.untilCompany = source.untilCompany;
      v.contested = source.contested;
      v.company = source.site.company;
      v.revealed = source.revealed;
    }
    villages.length = sim.villages.length;
    const known = side === undefined ? null : sim.knowledgeOf(side);
    view.navGrid = side === undefined ? sim.navGrid : sim.navGridFor(side);
    if (known === null) delete view.known;
    else view.known = known;
    return view;
  }
}

function copyPosition(out: Vec2, source: Vec2): void {
  out.x = source.x;
  out.y = source.y;
}

/**
 * Project a {@link BoardView} into the core-level {@link ObjectiveBoard} a mode's
 * `objectivesFor` plans over — decoupling the mode layer from the ai `BoardView`. The
 * rule fields are always present on a real match's view; the fallbacks (`''`, `'all'`,
 * `{}`, `[me]`) only ever apply to a hand-built fixture that omits them.
 */
export function objectiveBoardFromView(view: BoardView, me: SideId): ObjectiveBoard {
  return {
    sides: view.sides ?? [me],
    points: view.capturePoints.map((p) => ({
      id: p.id ?? '',
      owner: p.owner,
      capturableBy: p.capturableBy ?? 'all',
      requires: p.requires ?? {},
      capturingSide: p.capturingSide,
      captureProgress: p.captureProgress,
    })),
    payloads: (view.payloads ?? []).map((p) => ({ id: p.id, side: p.side })),
    flags: (view.flags ?? []).map((f) => ({ id: f.id, side: f.side, atHome: f.atHome })),
  };
}
