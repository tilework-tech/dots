import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import type { MoveOrder } from '../input/order';
import withdrawalTrace from './ridge-assault-withdrawal.trace.json';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'ridge-assault';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 8;
const GATES = ['north', 'road', 'south'] as const;
type Gate = (typeof GATES)[number];

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Ridge assault map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

/** Whether `p` lies inside the region `id` (rect or circle). */
function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  if (r.radius !== undefined) return near(p, r.pos, r.radius);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

function near(p: Vec2, q: Vec2, within: number): boolean {
  return Math.hypot(p.x - q.x, p.y - q.y) <= within;
}

const RIDGE = entity('ridge').pos;
const WESTERN_EDGE: Vec2 = { x: 8, y: RIDGE.y };

const enemies = (sim: Simulation) => sim.dots.filter((d) => d.side === 'B' && d.hp > 0);

/** The nearest living enemy to `from` within `within` of `around`, if any. */
function nearestEnemy(sim: Simulation, from: Vec2, around: Vec2, within: number): Vec2 | null {
  let best: Vec2 | null = null;
  let bestD = Infinity;
  for (const d of enemies(sim)) {
    if (!near(d.pos, around, within)) continue;
    const dist = Math.hypot(d.pos.x - from.x, d.pos.y - from.y);
    if (dist < bestD) {
      bestD = dist;
      best = d.pos;
    }
  }
  return best === null ? null : { x: best.x, y: best.y };
}

/**
 * A company that fights its way through a list of places in turn: at each, every fighter
 * goes for the nearest enemy within 14 of the place (re-aimed every half second), and the
 * company moves on once none is left there and most of it has arrived. On the last place
 * it stays, going for any enemy that comes within 16.
 */
class Company {
  private stage = 0;
  constructor(
    readonly ids: Set<number>,
    private readonly stops: Vec2[],
  ) {}

  orders(sim: Simulation): { id: number; to: Vec2 }[] {
    const alive = sim.dots.filter((d) => this.ids.has(d.id) && d.hp > 0);
    if (alive.length === 0) return [];
    const last = this.stage === this.stops.length - 1;
    const at = this.stops[this.stage]!;
    const reach = last ? 16 : 14;
    const cleared = enemies(sim).every((d) => !near(d.pos, at, 14));
    const arrived = alive.filter((d) => near(d.pos, at, 16)).length >= alive.length / 2;
    if (!last && cleared && arrived) this.stage++;
    const goal = this.stops[this.stage]!;
    return alive.map((d) => ({ id: d.id, to: nearestEnemy(sim, d.pos, goal, reach) ?? goal }));
  }
}

type Plan = 'feint' | `blob-${Gate}` | 'hang-back';
/** Where a company goes first on its way to each gate's outpost, keeping clear of the others. */
const WAY_ROUND: Record<Gate, Vec2[]> = { north: [{ x: 90, y: 40 }], road: [], south: [{ x: 90, y: 200 }] };

interface Played {
  result: MatchResult | null;
  /** Each distinct objective line, in the order shown. */
  lines: string[];
  /** Tick the ridge first became the player's. */
  fellAt: number | null;
  /** Whether the survivors of the road gate's outpost all stood in the gate at some point. */
  roadOutpostInGate: boolean;
}

/**
 * Play the Ridge assault headlessly against the AI.
 * - `feint`: six fighters go for the south outpost; the rest wait out of sight in the
 *   north-west until the objective line says the reserve is out, then fight through the
 *   north outpost and the north gate onto the ridge and stay there. Once it falls the six
 *   come up to the ridge too.
 * - `blob-<gate>`: the whole force fights through that gate's outpost and the gate onto the ridge.
 * - `hang-back`: the force stays at the western edge.
 * `watch` sees the sim after every tick.
 */
function play(plan: Plan, tier: AiTier = 'easy', watch?: (sim: Simulation, tick: number) => void): Played {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const played: Played = { result: null, lines: [], fellAt: null, roadOutpostInGate: false };
  const roadOutpost = new Set(enemies(sim).filter((d) => inRegion(d.pos, 'road-approach')).map((d) => d.id));
  const fighters = sim.dots.filter((d) => d.side === 'A').map((d) => d.id).sort((a, b) => a - b);
  const gate = (g: Gate) => entity(`${g}-gate`).pos;
  const approach = (g: Gate) => entity(`${g}-approach`).pos;
  const companies: Company[] = [];
  let mainSent = false;
  const main = new Set(plan === 'feint' ? fighters.slice(6) : fighters);
  const party = new Set(fighters.slice(0, 6));
  if (plan === 'feint') companies.push(new Company(party, [...WAY_ROUND.south, approach('south')]));
  let rejoined = false;
  let switched = false;
  let dripSent = false;
  if (plan.startsWith('blob-')) {
    const at = plan.slice('blob-'.length) as Gate;
    companies.push(new Company(main, [...WAY_ROUND[at], approach(at), gate(at), RIDGE]));
  }

  watch?.(sim, 0);
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan === 'hang-back' && t === 0) {
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: fighters }, path: [WESTERN_EDGE] });
    }
    if (plan === 'feint' && t === 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...main] }, path: [WAY_ROUND.north[0]!] });
    if (plan === 'feint' && !mainSent && played.lines.some((l) => /reserve/i.test(l))) {
      mainSent = true;
      companies.push(new Company(main, [...WAY_ROUND.north, approach('north'), gate('north'), RIDGE]));
    }
    // The reserve has gone over to the main body's gate: the main body goes in by the gate it left.
    if (plan === 'feint' && mainSent && !switched && played.lines.some((l) => /reserve has shifted/i.test(l))) {
      switched = true;
      companies[companies.length - 1] = new Company(main, [approach('south'), gate('south'), RIDGE]);
    }
    // The company that comes up from behind goes straight for the ridge.
    if (plan === 'feint' && !dripSent && played.lines.some((l) => /another company of ours is approaching/i.test(l))) {
      dripSent = true;
      const drip = new Set(sim.dots.filter((d) => d.side === 'A' && !fighters.includes(d.id)).map((d) => d.id));
      companies.push(new Company(drip, [approach('road'), RIDGE]));
    }
    if (plan === 'feint' && !rejoined && played.fellAt !== null) {
      rejoined = true;
      companies[0] = new Company(party, [RIDGE]);
    }
    if (t % 30 === 0) {
      for (const c of companies) for (const o of c.orders(sim)) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [o.id] }, path: [o.to] });
    }
    driver.runFrame(sim, DT, 1);
    if (played.fellAt === null && sim.capturePoints.find((p) => p.id === 'ridge')!.owner === 'A') played.fellAt = t + 1;
    const text = sim.getMatchStatus().objective?.text;
    if (text !== undefined && played.lines[played.lines.length - 1] !== text) played.lines.push(text);
    const outpost = enemies(sim).filter((d) => roadOutpost.has(d.id));
    if (outpost.length > 0 && outpost.every((d) => near(d.pos, entity('road-gate').pos, 10))) played.roadOutpostInGate = true;
    watch?.(sim, t + 1);
  }
  played.result = sim.getMatchResult();
  return played;
}

interface Recording extends Played {
  /** Where the reserve stood when the line said it was moving to the main body's gate. */
  reserveWhenMainAttacked: Vec2[];
  /** Where it stood fifteen seconds after that. */
  reserveAfterMove: Vec2[];
  /** The tick each enemy dot that appeared after the opening tick appeared. */
  arrivals: number[];
}

let recorded: Recording | undefined;

/** The easy-tier feint game, recorded once. */
function feintOnEasy(): Recording {
  if (recorded !== undefined) return recorded;
  const reserve = new Set<number>();
  const seen = new Map<number, number>();
  const counted = new Set<number>();
  let movedAt: number | null = null;
  const rec: Recording = { result: null, lines: [], fellAt: null, roadOutpostInGate: false, reserveWhenMainAttacked: [], reserveAfterMove: [], arrivals: [] };
  const played = play('feint', 'easy', (sim, tick) => {
    for (const d of enemies(sim)) {
      if (tick === 1 && inRegion(d.pos, 'reserve')) reserve.add(d.id);
      // A counter-attack dot first stands beyond the east edge and is given its hunt orders on landing.
      if (!seen.has(d.id)) seen.set(d.id, tick);
      if (tick > 1 && seen.get(d.id)! > 1 && d.hunter !== undefined && !counted.has(d.id) && ['north-road', 'east-road', 'south-road'].some((id) => near(d.pos, entity(id).pos, 24 + 12))) {
        counted.add(d.id);
        rec.arrivals.push(seen.get(d.id)!);
      }
    }
    const text = sim.getMatchStatus().objective?.text ?? '';
    if (rec.reserveWhenMainAttacked.length === 0 && /reserve has shifted/i.test(text)) {
      rec.reserveWhenMainAttacked = enemies(sim).filter((d) => reserve.has(d.id)).map((d) => ({ ...d.pos }));
      movedAt = tick;
    }
    if (movedAt !== null && tick === movedAt + 15 * 60) rec.reserveAfterMove = enemies(sim).filter((d) => reserve.has(d.id)).map((d) => ({ ...d.pos }));
  });
  recorded = { ...rec, ...played };
  return recorded;
}

let hungBack: Played | undefined;

/** The easy-tier game where the force stays at the western edge, played once. */
function hangBackOnEasy(): Played {
  hungBack ??= play('hang-back');
  return hungBack;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Ridge assault mission', { timeout: 180_000 }, () => {
  it('counts the time since the ridge fell, up to the hold the win needs, on every line after it falls', () => {
    const hold = getScenario(ID)!.ruleset.timers.find((t) => t.id === 'hold')!.startTicks / 60;
    const held: { text: string; done: number | undefined; target: number | undefined }[] = [];
    let fallen = false;
    const { result } = play('feint', 'easy', (sim) => {
      fallen ||= sim.capturePoints.find((p) => p.id === 'ridge')!.owner === 'A';
      if (!fallen) return;
      const objective = sim.getMatchStatus().objective!;
      const counter = [objective.progress, ...(objective.also ?? [])].find((c) => /fell/i.test(c?.label ?? ''));
      held.push({ text: objective.text, done: counter?.done, target: counter?.target });
    });

    expect(result).toEqual({ winner: 'A', reason: 'ridgeHeld' });
    for (const h of held) expect(h.target, h.text).toBe(hold);
    expect(held[0]!.done).toBe(0);
    expect(held.at(-1)!.done).toBe(hold);
  });

  it('is lost at nightfall when the force hangs back', () => {
    expect(hangBackOnEasy().result).toEqual({ winner: 'B', reason: 'nightfall' });
  });

  it('draws the outpost before the road gate back into it when the company comes up, and only then', () => {
    expect(near(entity('road-approach').pos, entity('road-gate').pos, 20)).toBe(false);

    expect(play('blob-road').roadOutpostInGate).toBe(true);
    expect(hangBackOnEasy().roadOutpostInGate).toBe(false);
  });

  it('brings the reserve out of the road cut to the first gate threatened, and moves it once to the gate where the main body shows', () => {
    const { reserveWhenMainAttacked, reserveAfterMove } = feintOnEasy();
    const nearest = (p: Vec2): Gate => (['north', 'road', 'south'] as const)
      .map((g) => ({ g, d: Math.hypot(p.x - entity(`${g}-gate`).pos.x, p.y - entity(`${g}-gate`).pos.y) }))
      .sort((a, b) => a.d - b.d)[0]!.g;

    expect(reserveWhenMainAttacked.length).toBeGreaterThan(0);
    for (const p of reserveWhenMainAttacked) expect(nearest(p)).toBe('south');
    expect(reserveAfterMove.length).toBeGreaterThan(0);
    for (const p of reserveAfterMove) expect(nearest(p)).toBe('north');
  });

  it('sends no eastern counter-attack before the ridge falls', () => {
    const { fellAt, arrivals } = feintOnEasy();

    expect(fellAt).not.toBeNull();
    expect(arrivals.length).toBeGreaterThan(0);
    for (const tick of arrivals) expect(tick).toBeGreaterThanOrEqual(fellAt!);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    let observer: PaceObserver | null = null;
    play('feint', 'easy', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  it('brings the delayed opening companies into contact on Medium within fifteen seconds', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    const observer = new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
    const ids = sim.dots.filter((d) => d.side === 'A').map((d) => d.id).sort((a, b) => a - b);
    for (let tick = 0; tick < 15 * 60; tick++) {
      if (tick === 3 * 60) {
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: ids.slice(0, 6) }, path: WAY_ROUND.south });
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: ids.slice(6) }, path: WAY_ROUND.north });
      }
      driver.runFrame(sim, DT, 1);
      observer.sample();
    }
    expect(observer.finish().firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
  });

  it('introduces fresh enemy troops at most twenty seconds apart throughout the assault and hold', () => {
    let seen = new Set<number>();
    let lastArrival = 0;
    let maximumGap = 0;
    let end = 0;
    let observer: PaceObserver | null = null;
    const played = play('feint', 'medium', (sim, tick) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
      const living = enemies(sim);
      if (tick > 1 && living.some((d) => !seen.has(d.id))) {
        maximumGap = Math.max(maximumGap, tick / 60 - lastArrival);
        lastArrival = tick / 60;
      }
      seen = new Set(living.map((d) => d.id));
      end = tick / 60;
    });
    expect(played.fellAt).not.toBeNull();
    expect(played.result).toEqual({ winner: 'A', reason: 'ridgeHeld' });
    expect(Math.max(maximumGap, end - lastArrival)).toBeLessThanOrEqual(20 + DT);
    const metrics = observer!.finish();
    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    const visible = [metrics.firstContactSeconds!, ...metrics.prompts.filter((p) => p.kind === 'enemy-visible' && p.seconds >= metrics.firstContactSeconds!).map((p) => p.seconds), end];
    expect(Math.max(...visible.slice(1).map((at, i) => at - visible[i]!))).toBeLessThanOrEqual(20 + DT);
  });

  it('sends sorties after a force that hangs back instead of leaving it undisturbed until nightfall', () => {
    let observer: PaceObserver | null = null;
    play('hang-back', 'medium', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
    });
    expect(observer!.finish().firstContactSeconds ?? Infinity).toBeLessThanOrEqual(60);
  });

  it('lets survivors withdraw after the assault instead of trapping them beyond enemy reach', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    // Fixed production input trace from the delayed player's woodland-pocket failure.
    for (let tick = 0; tick < 70 * 60 && sim.getMatchResult() === null; tick++) {
      for (const step of withdrawalTrace) if (step.tick === tick) driver.queueOrder(step.order as MoveOrder);
      driver.runFrame(sim, DT, 1);
    }
    expect(sim.getMatchResult()).toBeNull();
    const waiting = new Set(sim.dots.filter((d) => d.side === 'A').map((d) => d.id));
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...waiting] }, path: [WESTERN_EDGE] });
    for (let tick = 0; tick < 40 * 60 && sim.getMatchResult() === null; tick++) {
      driver.runFrame(sim, DT, 1);
      for (const id of waiting) {
        const dot = sim.dots.find((d) => d.id === id);
        if (dot === undefined || near(dot.pos, WESTERN_EDGE, 25)) waiting.delete(id);
      }
    }
    expect(waiting.size).toBe(0);
  });

  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) =>
        e.kind === 'declareVictory' || e.kind === 'declareDefeat' || e.kind === 'endMatch' ? [e.reason ?? t.id] : [],
      ),
    );

    expect(endings.length).toBeGreaterThan(0);
    // `groundOut` is core's automatic ending when the enemy's pool and field are spent.
    for (const reason of [...endings, 'groundOut']) {
      const banner = hudViewModel({
        timeRemaining: 0,
        sides: [],
        localTeam: 'A',
        result: { winner: 'B', reason },
        disconnected: false,
        overtime: false,
        outcomes: ruleset.hud?.outcomes,
      }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});


it('playtest 4 hides the since-fall counter while enemy gate reinforcements arrive', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge-assault')!, 3, 'medium'));
  for (let t = 0; t < 41 * 60; t++) {
    sim.step(DT);
    const o = sim.getMatchStatus().objective;
    expect([o?.progress, ...(o?.also ?? [])].some(c => /fell/i.test(c?.label ?? ''))).toBe(false);
  }
});


it('playtest 4 delivers ridge-assault reinforcements inside the map holding for their first order', () => {
  const scenario = getScenario('ridge-assault')!;
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const initial = new Set(sim.dots.filter(d => d.side === 'A').map(d => d.id));
  for (let t = 0; t < 50 * 60 + 1; t++) sim.step(1 / 60);
  const fresh = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian' && !initial.has(d.id));
  expect(fresh.length).toBeGreaterThan(0);
  const positions = fresh.map(d => ({ ...d.pos }));
  for (let tick = 0; tick < 20; tick++) sim.step(1 / 60);
  fresh.forEach((dot, i) => expect(Math.hypot(dot.pos.x - positions[i]!.x, dot.pos.y - positions[i]!.y)).toBeLessThan(4));
  const marked = sim.getReserveMarkers();
  expect(marked.some(marker => {
    const region = scenario.map.entities.find(e => e.id === marker.regionId);
    return region?.kind === 'region' && fresh.every(dot => Math.hypot(dot.pos.x - region.pos.x, dot.pos.y - region.pos.y) < 20);
  })).toBe(true);
  for (const dot of fresh) {
    expect(dot.target).toBeNull();
    expect(dot.scripted === true).toBe(false);
    expect(Math.min(dot.pos.x, scenario.map.bounds.width - dot.pos.x, dot.pos.y, scenario.map.bounds.height - dot.pos.y)).toBeGreaterThanOrEqual(60);
  }
});

describe('ridge-assault: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('ridge-assault', { overrun: /one survivor/i, goal: /take the ridge.*35 seconds.*our men alone.*summit/i, nightfall: /nightfall/i }));
  it('never talks about controls', () => expectNoControlWords('ridge-assault'));
});
