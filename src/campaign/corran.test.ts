import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Simulation, Vec2 } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { trainCars } from '../render/trains';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'corran';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 5;

function entity(id: string): { pos: Vec2; width?: number; height?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Corran map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number };
}

function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);

const boats = () => (getScenario(ID)!.map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'train' && s.vehicle === 'boat' ? [s] : []));
const hulls = (sim: Simulation): Vec2[] => boats().flatMap((b) => trainCars(b, sim.getTimerRun(b.timerId)).map((c) => c.pos));
let moored: Vec2 | undefined;
/** Where the boat lies moored: the spot its drawn hull holds longest. */
function mooring(): Vec2 {
  if (moored !== undefined) return moored;
  const held = new Map<string, { at: Vec2; seconds: number }>();
  for (let s = 0; s < 600; s++) {
    for (const b of boats()) {
      for (const c of trainCars(b, s * 60)) {
        const key = `${c.pos.x.toFixed(2)},${c.pos.y.toFixed(2)}`;
        held.set(key, { at: c.pos, seconds: (held.get(key)?.seconds ?? 0) + 1 });
      }
    }
  }
  moored = [...held.values()].sort((p, q) => q.seconds - p.seconds)[0]!.at;
  return moored;
}
/** The boat lies at its mooring. */
const boatIn = (sim: Simulation): boolean => hulls(sim).some((h) => dist(h, mooring()) < 0.5);

const marshalOf = (sim: Simulation): Dot | undefined => sim.dots.find((d) => d.side === 'A' && d.role === 'civilian');

type Plan = 'choices' | 'law' | 'escort' | 'shore' | 'idle';

/** The marshal's way to the quay by the south causeway, as map regions in order. */
const WAY = ['south-causeway-east', 'ford', 'south-causeway-west', 'quay'] as const;

/** Whether a causeway's planks are up: the water span under its drawn deck is on. */
function planksUp(sim: Simulation, causeway: 'north' | 'south'): boolean {
  const deck = sim.scenery.find((s) => s.kind === 'bridge' && dist(s.pos, entity(`${causeway}-planks`).pos) < 12);
  if (deck?.kind !== 'bridge' || deck.closedBy === undefined) return false;
  return sim.obstacles.some((o) => o.id === deck.closedBy && !o.inactive);
}

/** When the `law` plan's man comes down off Corran Law. */
const LAW_LEAVES = 70;

/** A line calling a party of their horse. */
const isCall = (line: string): boolean => /horse|riders/i.test(line) && /coming/i.test(line);

/** Of ours, the soldiers that answer to orders: not dug in, not marching to a place. */
const free = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.guard === undefined && d.scripted !== true);

/**
 * Play Corran Moss headlessly against the AI. Every half second:
 * - `escort`: the marshal walks the south causeway a waypoint at a time, waiting short of the ford until no enemy stands
 *   within 24 of it. Six bodyguards keep a ring round him, going only for an enemy within 20 of him. The rest go for
 *   the nearest enemy within 80 of him; failing that, until the ford is clear, for the nearest enemy within 40 of it;
 *   otherwise they keep a wider ring round him.
 * - `choices`: as `escort`, but first one man goes up Corran Law and stays, and one goes over the north causeway to
 *   the Ardmore watch and stays. Four go over the north causeway at once and stand on its planks until they are up.
 *   All the rest but six bodyguards go to Ruthven mill and strike the ring round it, and the marshal waits at the farm
 *   until it is relieved (or a minute has passed), whereupon they and its garrison join the screen. Once the marshal is over the moss, three
 *   stand on the south planks until they are up.
 * - `law`: as `escort`, but one man goes up Corran Law and stays there until `LAW_LEAVES`, then rejoins the screen.
 * - `shore`: as `choices`, but the marshal stops at the west end of the south causeway and never goes on to the quay.
 * - `idle`: no orders.
 */
function play(plan: Plan, tier: AiTier = 'medium', watch?: (sim: Simulation) => void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const way = WAY.map((id) => entity(id).pos);
  if (plan === 'shore') way[way.length - 1] = entity('south-causeway-west').pos;
  const choosing = plan === 'choices' || plan === 'shore';
  const ford = entity('ford').pos;
  const farm = entity('farm').pos;
  const mill = entity('mill').pos;
  const toArdmore = ['north-causeway-east', 'north-causeway-west', 'ardmore-watch'].map((id) => entity(id).pos);
  // The jobs of the opening force (the soldiers in the farmyard), by id; the rest screen the marshal.
  const ids = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && dist(d.pos, farm) < 30).map((d) => d.id);
  const law = ids[0];
  const ardmore = ids[1];
  const northPlanks = new Set(ids.slice(2, 6));
  const southPlanks = new Set(ids.slice(6, 9));
  // Every man left but six bodyguards goes to the mill.
  const relief = new Set(ids.slice(9, ids.length - 6));
  let ardmoreLeg = 0;
  let northLeg = 0;
  const toNorthPlanks = ['north-causeway-east', 'north-planks'].map((id) => entity(id).pos);
  let leg = 0;
  const order = (d: Dot, to: Vec2) => {
    if (dist(to, d.pos) > 2) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [d.id] }, path: [to] });
  };
  const halt = (d: Dot) => driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [d.id] }, path: [{ ...d.pos }] });
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan !== 'idle' && t % 30 === 0) {
      const marshal = marshalOf(sim);
      const enemies = sim.dots.filter((d) => d.side === 'B');
      const nearest = (p: Vec2, within: number): Vec2 | null => {
        let best = within;
        let found: Vec2 | null = null;
        for (const e of enemies) if (dist(e.pos, p) < best) [best, found] = [dist(e.pos, p), e.pos];
        return found;
      };
      const fordHeld = enemies.some((e) => dist(e.pos, ford) < 24);
      const millHeld = choosing && enemies.some((e) => dist(e.pos, mill) < 30) && t < 60 / DT;
      const over = marshal !== undefined && inRegion(marshal.pos, 'west-shore');
      if (marshal !== undefined) {
        if (leg < way.length - 1 && dist(marshal.pos, way[leg]!) < 4) leg++;
        if (millHeld) halt(marshal);
        else if (fordHeld && WAY[leg] === 'ford') halt(marshal);
        else order(marshal, way[leg]!);
      }
      // A soldier's own job, if he has one: where he goes instead of screening the marshal.
      const job = (f: Dot): Vec2 | null => {
        if ((choosing || (plan === 'law' && t < LAW_LEAVES / DT)) && f.id === law) return entity('corran-law').pos;
        if (!choosing) return null;
        if (f.id === ardmore) {
          if (ardmoreLeg < toArdmore.length - 1 && dist(f.pos, toArdmore[ardmoreLeg]!) < 4) ardmoreLeg++;
          return toArdmore[ardmoreLeg]!;
        }
        if (millHeld && relief.has(f.id)) return nearest(mill, 30) ?? mill;
        if (over && southPlanks.has(f.id) && !planksUp(sim, 'south')) return entity('south-planks').pos;
        if (northPlanks.has(f.id) && !planksUp(sim, 'north')) {
          if (northLeg < toNorthPlanks.length - 1 && dist(f.pos, toNorthPlanks[northLeg]!) < 6) northLeg++;
          return toNorthPlanks[northLeg]!;
        }
        return null;
      };
      const screen: Dot[] = [];
      for (const f of free(sim)) {
        const to = job(f);
        if (to !== null) order(f, to);
        else screen.push(f);
      }
      if (marshal !== undefined) {
        screen.forEach((f, i) => {
          const guard = i < 6;
          const ring = guard ? 5 : 12;
          const place = { x: marshal.pos.x + ring * Math.cos(i * 2.4), y: marshal.pos.y + ring * Math.sin(i * 2.4) };
          const foe = guard ? nearest(marshal.pos, 20) : (nearest(marshal.pos, 80) ?? (fordHeld ? nearest(ford, 40) : null));
          order(f, foe ?? place);
        });
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

/**
 * How a first-time player runs Corran Moss, each order given once, two seconds after the
 * moment it answers, with WHOLE ARMY for the escort (the litter's pace):
 * - `first-timer`: everyone walks the marshal over the north causeway to the quay. Once he
 *   is over, the four nearest go to pull up the planks behind him and four more the other
 *   causeway's planks, and each four come back to him once the line says their planks are up.
 *   If he stands still for six seconds short of the quay, his escort is ordered on again.
 * - `escort-only`: the same walk to the quay, and nothing else.
 * - `shore`: the escort pulls both planks but stops on the west shore instead of boarding.
 */
function firstTimer(plan: 'first-timer' | 'escort-only' | 'shore', tier: AiTier, watch?: (sim: Simulation) => void): MatchResult | null {
  const REACT = 2 * 60;
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  watch?.(sim);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const way = ['north-causeway-east', 'north-causeway-west', ...(plan === 'shore' ? [] : ['quay'])].map((id) => entity(id).pos);
  const jobs = new Map<string, number[]>();
  const busy = (id: number): boolean => [...jobs.values()].some((ids) => ids.includes(id));
  let leg = 0;
  let overAt: number | null = null;
  let line = '';
  let shownAt = 0;
  let checkAt = REACT;
  let from: Vec2 | null = null;
  const walk = (marshal: Dot): void => {
    while (leg < way.length - 1 && dist(marshal.pos, way[leg]!) < 10) leg++;
    const path = [{ ...marshal.pos }, ...way.slice(leg)];
    if (jobs.size === 0) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path });
    else driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [marshal.id, ...free(sim).filter((d) => !busy(d.id)).map((d) => d.id)] }, path });
  };
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    const marshal = marshalOf(sim);
    const text = sim.getMatchStatus().objective?.text ?? '';
    if (text !== line) { line = text; shownAt = t; }
    if (marshal !== undefined) {
      if (t === REACT) { walk(marshal); from = { ...marshal.pos }; }
      if (t === checkAt + 6 * 60 && from !== null) {
        if (dist(marshal.pos, from) < 3 && !inRegion(marshal.pos, 'quay')) walk(marshal);
        from = { ...marshal.pos };
        checkAt = t;
      }
      if (plan !== 'escort-only') {
        if (overAt === null && inRegion(marshal.pos, 'west-shore')) overAt = t + REACT;
        if (t === overAt) {
          for (const side of ['north', 'south'] as const) {
            const planks = entity(`${side}-planks`).pos;
            const crew = free(sim).filter((d) => !busy(d.id)).sort((a, b) => dist(a.pos, planks) - dist(b.pos, planks)).slice(0, 4).map((d) => d.id);
            jobs.set(side, crew);
            driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: crew }, path: [planks] });
          }
        }
        for (const side of ['north', 'south'] as const) {
          const crew = jobs.get(side);
          if (crew !== undefined && t === shownAt + REACT && new RegExp(`${side} planks are up`).test(line)) {
            jobs.delete(side);
            driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: crew }, path: [{ ...marshal.pos }] });
          }
        }
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

let delayedEscortPace: ReturnType<PaceObserver['finish']> | undefined;
function firstTimerPace(): ReturnType<PaceObserver['finish']> {
  if (delayedEscortPace !== undefined) return delayedEscortPace;
  let observer: PaceObserver | undefined;
  firstTimer('first-timer', 'medium', (sim) => {
    observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
    observer.sample();
  });
  delayedEscortPace = observer!.finish();
  return delayedEscortPace;
}

describe('Corran Moss mission', { timeout: 120_000 }, () => {
  it('frees the garrison of Ruthven mill to take orders once the ring round it is cleared, and not before', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    const mill = entity('mill').pos;
    const farm = entity('farm').pos;
    // Six stay with Hale while the relief detachment clears the mill.
    const opening = new Set(free(sim).slice(6).map((d) => d.id));
    const garrison = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && dist(d.pos, mill) < 16).map((d) => d.id);
    const at = (id: number) => sim.dots.find((d) => d.id === id)?.pos;
    const sendGarrisonToFarm = () => driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: garrison }, path: [farm] });

    // Ordered off while the ring stands, the garrison stays at the mill.
    sendGarrisonToFarm();
    for (let t = 0; t < 3 / DT; t++) driver.runFrame(sim, DT, 1);
    const stayed = garrison.filter((id) => dist(at(id)!, mill) < 16).length;

    // The opening force cuts down the ring; once the line says the mill is relieved, the garrison answers.
    let cleared = -1;
    for (let t = 0; t < 70 / DT && sim.getMatchResult() === null && cleared < 0; t++) {
      if (t % 30 === 0) {
        const ring = sim.dots.filter((d) => d.side === 'B' && dist(d.pos, mill) < 40);
        for (const f of sim.dots.filter((d) => opening.has(d.id))) {
          const target = ring.sort((p, q) => dist(p.pos, f.pos) - dist(q.pos, f.pos))[0]?.pos ?? mill;
          driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [f.id] }, path: [target] });
        }
      }
      driver.runFrame(sim, DT, 1);
      if (/relieved/i.test(sim.getMatchStatus().objective?.text ?? '')) cleared = t;
    }
    // They form up in the yard first.
    for (let t = 0; t < 4 / DT; t++) driver.runFrame(sim, DT, 1);
    sendGarrisonToFarm();
    for (let t = 0; t < 6 / DT; t++) driver.runFrame(sim, DT, 1);
    const alive = garrison.filter((id) => at(id) !== undefined);
    const left = alive.filter((id) => dist(at(id)!, mill) > 20).length;

    expect(garrison.length, 'ours at the mill').toBeGreaterThan(0);
    expect(stayed, 'pinned while the ring stands').toBe(garrison.length);
    expect(cleared, 'the mill relieved').toBeGreaterThan(0);
    expect(alive.length, 'some of the garrison lives').toBeGreaterThan(0);
    expect(left, 'they go where they are sent').toBe(alive.length);
  });

  it('calls a party on the line only while the watch over its road is manned', () => {
    const calls = (plan: Plan, tier: AiTier = 'medium'): { at: number; line: string }[] => {
      const seen: { at: number; line: string }[] = [];
      let tick = 0;
      play(plan, tier, (sim) => {
        tick++;
        const line = sim.getMatchStatus().objective?.text ?? '';
        if (isCall(line) && seen.at(-1)?.line !== line) seen.push({ at: tick * DT, line });
      });
      return seen;
    };
    const unwatched = calls('escort');
    const lawOnly = calls('law');
    const both = calls('choices', 'easy');
    const fromWest = (c: { line: string }) => /Ardmore/.test(c.line);

    expect(unwatched, 'no watch manned, no call').toEqual([]);
    expect(lawOnly.filter((c) => !fromWest(c)).length, 'Corran Law manned: the parties from the east are called').toBeGreaterThan(0);
    expect(lawOnly.filter(fromWest), 'the Ardmore watch unmanned: none from the north-west').toEqual([]);
    expect(lawOnly.filter((c) => c.at > LAW_LEAVES + 2), 'Corran Law left: no more calls').toEqual([]);
    expect(both.filter(fromWest).length, 'the Ardmore watch manned: the parties from the north-west are called').toBeGreaterThan(0);
  });

  it('closes a causeway for good once its planks are up, so that horse east of the moss with both up never reach the west', () => {
    // East of the moss is east of where the causeways leave it; west is west of the planks.
    const east = Math.min(entity('north-causeway-east').pos.x, entity('south-causeway-east').pos.x);
    const west = Math.max(entity('north-planks').pos.x, entity('south-planks').pos.x);
    let both = -1;
    const stranded = new Set<number>();
    let crossed = 0;
    let tick = 0;
    let aliveAtEnd = 0;
    firstTimer('first-timer', 'easy', (sim) => {
      tick++;
      if (both < 0 && planksUp(sim, 'south') && planksUp(sim, 'north')) both = tick;
      if (both >= 0) for (const d of sim.dots) if (d.side === 'B' && d.hunter !== undefined && d.pos.x > east) stranded.add(d.id);
      if (both >= 0) crossed += sim.dots.filter((d) => stranded.has(d.id) && d.pos.x < west).length;
      if (sim.getMatchResult() !== null) aliveAtEnd = sim.dots.filter((d) => stranded.has(d.id)).length;
    });

    expect(both, 'both planks came up').toBeGreaterThan(0);
    expect((tick - both) * DT, 'with time to spare before the end').toBeGreaterThan(20);
    expect(stranded.size, 'horse were east of the moss after').toBeGreaterThan(0);
    expect(aliveAtEnd, 'and lived to the end').toBeGreaterThan(0);
    expect(crossed, 'none of them crossed after').toBe(0);
  });

  it('pulls up no planks while the marshal is still east of the moss', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    const ours = free(sim).map((d) => d.id);
    const party = ours.slice(0, 6);
    const planks = entity('north-planks').pos;
    const steps = ['north-causeway-east', 'north-planks'].map((id) => entity(id).pos);
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: party }, path: steps });
    // The marshal and the rest wait at the east end of the causeway.
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [marshalOf(sim)!.id, ...ours.slice(6)] }, path: [steps[0]!] });
    let stoodThere = 0;
    for (let t = 0; t < 50 / DT && sim.getMatchResult() === null; t++) {
      driver.runFrame(sim, DT, 1);
      if (sim.dots.filter((d) => party.includes(d.id) && dist(d.pos, planks) < 8).length >= 2) stoodThere++;
    }

    // Over twice as long as the planks take to pull up once he is over.
    expect(stoodThere * DT, 'the party stood on the planks a good while').toBeGreaterThan(16);
    expect(planksUp(sim, 'north')).toBe(false);
  });

  it.each(['easy', 'medium'] as const)('is won on %s by a first-timer who walks the marshal over with the whole army and pulls up the planks behind him', (tier) => {
    expect(firstTimer('first-timer', tier)).toEqual({ winner: 'A', reason: 'marshalAway' });
  });

  it('is lost on medium by a first-timer who only walks the marshal to the quay: their horse come over the moss after him', () => {
    expect(firstTimer('escort-only', 'medium')?.winner).toBe('B');
  });

  it('is lost within ninety seconds when nobody moves: a troop of their horse rides into the farm', () => {
    let seconds = 0;
    expect(play('idle', 'medium', (sim) => { seconds = sim.getElapsed(); })).toEqual({ winner: 'B', reason: 'marshalKilled' });
    expect(seconds).toBeLessThanOrEqual(90);
  });

  it('puts a delayed whole-army escort into its first fight within fifteen seconds on Medium', () => {
    expect(firstTimerPace().firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
  });

  it('brings fresh horse at most twenty seconds apart throughout a Medium escort', () => {
    const metrics = firstTimerPace();
    for (const kind of ['enemy-spawn', 'enemy-visible'] as const) {
      const arrivals = metrics.prompts.filter((prompt) => prompt.kind === kind).map((prompt) => prompt.seconds);
      const boundaries = [metrics.firstContactSeconds!, ...arrivals.filter((at) => at >= metrics.firstContactSeconds!), metrics.durationSeconds];
      expect(arrivals.length).toBeGreaterThan(3);
      for (let index = 1; index < boundaries.length; index++) {
        expect(boundaries[index]! - boundaries[index - 1]!, `${kind} gap ending at ${boundaries[index]}`).toBeLessThanOrEqual(20);
      }
    }
    expect(metrics.maxVisiblePromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    let observer: PaceObserver | null = null;
    play('choices', 'easy', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  it('is lost when the marshal is not at the quay while the boat lies in: it sails without him', () => {
    expect(firstTimer('shore', 'easy')).toEqual({ winner: 'B', reason: 'boatGone' });
  });

  it('wins only once the boat is in: a marshal at the quay early waits for it there', () => {
    let tick = 0;
    let reached = -1;
    let boatThen = true;
    let boatAtEnd = false;
    const result = firstTimer('first-timer', 'easy', (sim) => {
      tick++;
      const marshal = marshalOf(sim);
      const isIn = boatIn(sim);
      if (reached < 0 && marshal !== undefined && inRegion(marshal.pos, 'quay')) [reached, boatThen] = [tick, isIn];
      if (sim.getMatchResult() !== null) boatAtEnd = isIn;
    });

    expect(result).toEqual({ winner: 'A', reason: 'marshalAway' });
    expect(reached, 'the marshal reached the quay').toBeGreaterThan(0);
    expect(boatThen, 'the boat was not yet in when he got there').toBe(false);
    expect(boatAtEnd, 'the boat is in when he is taken off').toBe(true);
  });

  it('lets the player walk the marshal where he is sent', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    const marshal = marshalOf(sim)!.id;
    const at = (id: number) => ({ ...sim.dots.find((d) => d.id === id)!.pos });
    const to = entity('quay').pos;
    const from = at(marshal);
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [marshal] }, path: [to] });
    for (let t = 1; t <= 10 / DT; t++) driver.runFrame(sim, DT, 1);

    expect(dist(at(marshal), to), 'closer to where he was sent').toBeLessThan(dist(from, to) - 30);
  });

  it('calls each horse party freshly on the line before it comes while the watches are manned', () => {
    const { width } = getScenario(ID)!.map.bounds;
    const known = new Set<number>();
    const parties = new Map<string, number>();
    const lines: string[] = [];
    // Whether a man of ours stands on each watch, tick by tick: the east roads are seen from Corran Law, the west from the Ardmore watch.
    const watched = { east: [] as boolean[], west: [] as boolean[] };
    const onWatch = (sim: Simulation, id: string): boolean => {
      const w = entity(id) as { pos: Vec2; radius?: number };
      return sim.dots.some((d) => d.side === 'A' && d.hp > 0 && d.role !== 'civilian' && dist(d.pos, w.pos) <= w.radius!);
    };
    play('choices', 'medium', (sim) => {
      lines.push(sim.getMatchStatus().objective?.text ?? '');
      watched.east.push(onWatch(sim, 'corran-law'));
      watched.west.push(onWatch(sim, 'ardmore-watch'));
      const tick = lines.length;
      for (const d of sim.dots) {
        if (d.side !== 'B' || known.has(d.id)) continue;
        known.add(d.id);
        // A party is the dots coming in on one tick on one side of the map.
        const key = `${tick}:${d.pos.x < width / 2 ? 'west' : 'east'}`;
        if (tick > 1) parties.set(key, tick);
      }
    });
    const called = (i: number) => isCall(lines[i - 1] ?? '');

    // A party is called only while its watch is manned; one whose watchman fell before it set off goes uncalled.
    const manned = [...parties.entries()].filter(([key, tick]) => watched[key.endsWith('east') ? 'east' : 'west'].slice(tick - 12 / DT, tick).every(Boolean));
    expect(manned.length, 'parties come while the watches are manned').toBeGreaterThan(3);
    for (const [, tick] of manned) {
      // The call is new: the line changed to it between 3 and 12 s before the party came.
      const fresh = Array.from({ length: 9 / DT }, (_, k) => tick - 3 / DT - k).some((i) => called(i) && lines[i - 1] !== lines[i - 2]);
      expect(fresh, `a fresh call before the party at ${(tick * DT).toFixed(1)} s`).toBe(true);
    }
  });

  it('has the cast name, early on, the watches that see their riders coming and the ring that must fall to free Ruthven mill', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    for (let t = 0; t < 8 * 60; t++) sim.step(DT);
    const said = sim.getDialogue().flatMap(e => e.lines.map(l => l.text)).join(' | ');

    expect(said).toMatch(/Corran Law/);
    expect(said).toMatch(/Ardmore watch/);
    const ring = getScenario(ID)!.map.entities.filter((e) => e.kind === 'unit' && /^ring-\d+$/.test(e.id)).length;
    expect(ring).toBeGreaterThan(0);
    expect(said).toMatch(new RegExp(`all ${ring} .*Ruthven|Ruthven.* all ${ring}`, "i"));
  });

  it('says, once the boat is in sight, how long it will lie at the quay', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    let seen = '';
    let alongsideAt = 0;
    let t = 0;
    for (; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
      sim.step(DT);
      const text = sim.getMatchStatus().objective?.text ?? '';
      if (/in sight/.test(text)) seen = text;
      if (alongsideAt === 0 && boatIn(sim)) alongsideAt = t;
    }
    const lies = Math.round((t - alongsideAt) / 60);

    expect(sim.getMatchResult()?.reason).toBe('boatGone');
    expect(seen).toContain(`${Math.floor(lies / 60)}:${String(lies % 60).padStart(2, '0')}`);
  });

  it('once the marshal is over the moss, marks both plank ends and says how they are pulled up, with each pull counted on the line', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    // Past the opening lines, before the first party of horse.
    for (let t = 0; t < 10 * 60; t++) sim.step(DT);
    const markedBefore = sim.regions.filter((r) => r.marked === true && /planks/.test(r.id)).length;
    const marshal = marshalOf(sim)!;
    marshal.pos = { ...entity('quay').pos };
    for (let t = 0; t < 60; t++) sim.step(DT);
    const prompt = sim.getMatchStatus().objective!;
    const marked = sim.regions.filter((r) => r.marked === true).map((r) => r.id);
    const crew = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.guard === undefined).slice(0, 2);
    for (let t = 0; t < 3 * 60; t++) {
      for (const d of crew) d.pos = { ...entity('north-planks').pos };
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
      sim.step(DT);
    }
    const counters = [sim.getMatchStatus().objective!.progress, ...(sim.getMatchStatus().objective!.also ?? [])];
    const north = counters.find((c) => /north planks/.test(c?.label ?? ''));

    expect(markedBefore).toBe(0);
    expect(marked).toEqual(expect.arrayContaining(['north-planks', 'south-planks']));
    expect(prompt.text).toMatch(/planks/);
    expect(prompt.text).toMatch(/2 men/);
    expect(prompt.text).toMatch(/no enemies/i);
    expect(north?.done).toBeGreaterThanOrEqual(2);
    expect(north?.target).toBe(6);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'declareVictory' ? [e.reason ?? t.id] : [])));

    expect(endings.length).toBeGreaterThan(0);
    for (const reason of endings) {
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


describe('playtest 4 Corran guidance', () => {
  it('keeps the boat window and the quay win action visible through opening news', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('corran')!, 3, 'medium'));
    for (let tick = 0; tick < 6 * 60; tick++) {
      sim.step(DT);
      const line = sim.getMatchStatus().objective!.text;
      expect(line).toMatch(/quay/i);
      expect(line).toMatch(/0:45/);
    }
  });

  it('counts the living fighters inside Hale’s shield ring on the objective', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('corran')!, 3, 'medium'));
    const marshal = marshalOf(sim)!;
    const soldiers = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian');
    for (const soldier of soldiers) soldier.pos = { x: 20, y: 20 };
    soldiers[0]!.pos = { x: marshal.pos.x - 3, y: marshal.pos.y };
    soldiers[1]!.pos = { x: marshal.pos.x + 3, y: marshal.pos.y };
    sim.step(DT);
    const objective = sim.getMatchStatus().objective!;
    const ring = [objective.progress, ...(objective.also ?? [])].find(c => /ring/i.test(c?.label ?? ''));
    expect(ring).toMatchObject({ done: 2, target: 2 });
  });
});

describe('corran dialogue', () => {
  it('opens with a pausing spoken order from the cast that rings the first place to go', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('corran')!, 1, 'medium'));
    sim.step(1 / 60);
    const [opening] = sim.getDialogue();
    expect(opening).toMatchObject({ order: true, pause: true, target: { entityId: 'marshal' } });
    expect(opening!.lines[0]!.speaker).toBe('hale');
  });

  it('never tells the player in speech how to move Hale, and a whole-force drag takes him west with two guards beside him', () => {
    const scenario = getScenario('corran')!;
    expect(scenario.briefing).not.toMatch(/WHOLE ARMY/);
    expect(scenario.briefing).not.toMatch(/keeps pace/);
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 1, 'easy'));
    sim.step(1 / 60);
    const opening = sim.getDialogue()[0]!.lines.map(l => l.text).join(' ');
    expect(opening).not.toMatch(/WHOLE ARMY|send me/i);

    const hale = () => sim.dots.find(d => d.entityId === 'marshal')!;
    const start = { ...hale().pos };
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [{ x: start.x - 60, y: start.y }] }, sim.navGrid);
    for (let t = 0; t < 4 * 60; t++) sim.step(1 / 60);
    expect(hale().pos.x).toBeLessThan(start.x - 20);
    const guards = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian' && dist(d.pos, hale().pos) <= 10);
    expect(guards.length).toBeGreaterThanOrEqual(2);
  });

  it('rings the farm when it calls the troop riding on it', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('corran')!, 1, 'easy'));
    sim.step(1 / 60);
    const lookout = sim.dots.find(d => d.side === 'A' && d.role !== 'civilian')!;
    for (let t = 0; t < 60 * 60 && !sim.getDialogue().some(e => /riders is coming for Corran farm/.test(e.lines[0]!.text)); t++) {
      lookout.pos = { ...entity('corran-law').pos };
      sim.step(1 / 60);
    }
    const call = sim.getDialogue().find(e => /riders is coming for Corran farm/.test(e.lines[0]!.text));
    expect(call).toMatchObject({ order: true, target: { regionId: 'farm' } });
  });
});

describe('corran: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('corran', { goal: /get me to the quay/i, marshalKilled: /die.*war is lost/i, boatGone: /miss the boat.*war is lost/i }));
  it('never talks about controls', () => expectNoControlWords('corran'));
  // Enemy cavalry are called riders throughout the mission.
  it('calls enemy cavalry riders, never horse, in the briefing and every spoken line', () => {
    const scenario = getScenario('corran')!;
    const spoken = scenario.ruleset.triggers.flatMap(t => t.effects.flatMap(e => (e.kind === 'say' ? e.lines.map(l => l.text) : [])));
    expect([scenario.briefing, ...spoken].filter(text => /\bhorse\b/i.test(text))).toEqual([]);
  });
});
