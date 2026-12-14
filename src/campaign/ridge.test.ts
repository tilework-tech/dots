import { describe, expect, it } from 'vitest';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { hudRules, hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { FrontObserver } from './fronts.testkit';
import { PaceObserver } from './pace.testkit';

const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 8;
/** Each pass through the crest, how the objective line names it, and the road its push sets off from. */
const PASSES = [
  { id: 'north-pass', name: /north pass/i, road: 'north-hunters' },
  { id: 'road-cut', name: /road cut/i, road: 'road-hunters' },
  { id: 'south-pass', name: /south pass/i, road: 'south-hunters' },
] as const;
/** The road regions at the east edge the pushes set off from. */
const ROADS = PASSES.map((p) => p.road);

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario('ridge')!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Ridge map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

/** Whether `p` lies inside the rectangular region `id`. */
function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

function near(p: Vec2, q: Vec2, within: number): boolean {
  return Math.hypot(p.x - q.x, p.y - q.y) <= within;
}

/** The centre of the mission's `exit` region — where the wounded leave the field. */
const HOME: Vec2 = entity('exit').pos;
const PASS_REGIONS = PASSES.map((p) => ({ ...p, ...entity(p.id) }));
/** The crest runs north–south through the passes: its east and west faces. */
const CREST_EAST = Math.max(...PASS_REGIONS.map((p) => p.pos.x + p.width! / 2));
const CREST_WEST = Math.min(...PASS_REGIONS.map((p) => p.pos.x - p.width! / 2));

type Plan = 'hold' | 'ferry';

/** Where the `hold` plan meets a push at each pass (just west of it), and how the objective line names it. */
const STANDS: { name: RegExp; at: Vec2 }[] = [
  { name: /north pass/i, at: { x: 205, y: 46 } },
  { name: /road cut/i, at: { x: 214, y: 120 } },
  { name: /south pass/i, at: { x: 212, y: 195 } },
  { name: /road west/i, at: entity('road-west').pos },
];
/** Fighters the `hold` plan keeps at the dressing station. */
const STATION_GUARD = 4;
/** How far round the station the guard, and round each stand the company, goes for the nearest enemy. */
const GUARD_RANGE = 30;
const STAND_RANGE = 35;
/** How far round a stand the company watches for enemy dots, and what a pass named on the objective line is worth in them. */
const WATCH_RANGE = 50;
const CALLED_WEIGHT = 12;
/** How far east of a stand the company looks for wounded still coming in to it, and what each is worth in enemy dots. */
const INCOMING_RANGE = 100;
const INCOMING_WEIGHT = 4;

/** The enemy dot nearest `at` within `within`, else `at` itself. */
function clearingTarget(sim: Simulation, at: Vec2, within: number): Vec2 {
  let best = at;
  let bestD = within;
  for (const d of sim.dots) {
    const dist = Math.hypot(d.pos.x - at.x, d.pos.y - at.y);
    if (d.side === 'B' && dist <= bestD) {
      bestD = dist;
      best = d.pos;
    }
  }
  return { x: best.x, y: best.y };
}

/**
 * Play Ridge headlessly against the AI; the wounded are the player's civilian dots. The
 * fighters start at their posts (the company at the dressing station, pickets at the
 * passes, a watch on the crag).
 * - `hold`: a small guard stays at the dressing station and the rest of the company goes
 *   to meet the push at each pass the objective line names (and any enemy seen coming at
 *   a pass, and any wounded still coming in over it), shared out by how much each is
 *   worth, clearing the enemy nearest each; every
 *   wounded dot is sent west as soon as it is over the crest and takes orders.
 * - `ferry`: as `hold` for the wounded, but the fighters are never ordered.
 * `watch` sees the sim after every tick.
 */
function playRidge(
  plan: Plan,
  tier: AiTier = 'easy',
  watch?: (sim: Simulation) => void,
): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario('ridge')!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const fighters = () => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
  const order = (ids: number[], to: Vec2) => {
    if (ids.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids }, path: [to] });
  };
  const sent = new Set<number>();
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    const due: number[] = [];
    for (const d of sim.dots) {
      // A wounded dot takes orders once it is over the crest (its march in done).
      if (d.side !== 'A' || d.role !== 'civilian' || d.scripted === true) continue;
      if (sent.has(d.id)) continue;
      sent.add(d.id);
      due.push(d.id);
    }
    order(due, HOME);
    if (plan === 'hold' && t % 30 === 0) {
      const station = entity('aid-station').pos;
      const byStation = fighters().sort(
        (a, b) => Math.hypot(a.pos.x - station.x, a.pos.y - station.y) - Math.hypot(b.pos.x - station.x, b.pos.y - station.y),
      );
      order(byStation.slice(0, STATION_GUARD).map((d) => d.id), clearingTarget(sim, station, GUARD_RANGE));
      const company = byStation.slice(STATION_GUARD).sort((a, b) => a.id - b.id);
      const text = sim.getMatchStatus().objective?.text ?? '';
      const weight = (s: (typeof STANDS)[number]): number =>
        (s.name.test(text) ? CALLED_WEIGHT : 0) +
        sim.dots.filter((d) => d.side === 'B' && near(d.pos, s.at, WATCH_RANGE)).length +
        INCOMING_WEIGHT *
          sim.dots.filter((d) => d.side === 'A' && d.scripted === true && d.pos.x > s.at.x && near(d.pos, s.at, INCOMING_RANGE)).length;
      const hot = STANDS.filter((s) => weight(s) > 0);
      if (hot.length === 0) {
        order(company.map((d) => d.id), station);
      } else {
        const total = hot.reduce((n, s) => n + weight(s), 0);
        let from = 0;
        hot.forEach((s, i) => {
          const to = i === hot.length - 1 ? company.length : from + Math.round((company.length * weight(s)) / total);
          order(company.slice(from, to).map((d) => d.id), clearingTarget(sim, s.at, STAND_RANGE));
          from = to;
        });
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

/**
 * Play Ridge as a first-time player does, each order given once, two seconds after what
 * prompts it: every wounded man is sent to the marked evacuation line as he comes to take orders,
 * and
 * - `beyond`: the company goes beyond each pass the objective line names, to its mouth;
 * - `camp`: the whole garrison goes to the road cut at the start and stays.
 */
function playLikeAFirstTimer(plan: 'beyond' | 'camp', tier: AiTier, watch?: (sim: Simulation) => void): MatchResult | null {
  const REACT = 2 * 60;
  const def = scenarioMatchDefinition(getScenario('ridge')!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const order = (ids: number[], to: Vec2): void => {
    if (ids.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids }, path: [to] });
  };

  const initial = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian');
  const company = initial.filter(d => d.entityId?.startsWith('station-company'));
  const others = initial.filter(d => !d.entityId?.startsWith('station-company'));
  const brigades = [[...company.slice(0, Math.ceil(company.length / 2)), ...others.filter(d => /^(cut-post|south-watch)/.test(d.entityId ?? ''))].map(d => d.id),
    [...company.slice(Math.ceil(company.length / 2)), ...others.filter(d => !/^(cut-post|south-watch)/.test(d.entityId ?? ''))].map(d => d.id)];
  const fronts = ['road', 'north'];
  const recruits = new Map<number, number>();
  const free = new Map<number, number>();
  const sent = new Set<number>();
  let line = '';
  let shownAt = 0;
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    for (const d of sim.dots) {
      if (d.side === 'A' && d.role === 'civilian' && d.scripted !== true && !free.has(d.id)) free.set(d.id, t);
    }
    const due = [...free].filter(([id, at]) => !sent.has(id) && t >= at + REACT).map(([id]) => id);
    due.forEach((id) => sent.add(id));
    order(due, HOME);
    if (plan === 'beyond') {
      for (const d of sim.dots) if (d.side === 'A' && d.role !== 'civilian' && !d.entityId && !brigades.some(g => g.includes(d.id)) && !recruits.has(d.id)) recruits.set(d.id, t);
      const due = [...recruits].filter(([, at]) => t >= at + REACT).map(([id]) => id);
      if (due.length) {
        const sizes = brigades.map(g => sim.dots.filter(d => g.includes(d.id)).length);
        const index = sizes.indexOf(Math.min(...sizes));
        brigades[index]!.push(...due);
        due.forEach(id => recruits.delete(id));
        order(due, entity(`${fronts[index]}-mouth`).pos);
      }
    }
    const text = sim.getMatchStatus().objective?.text ?? '';
    if (text !== line) { line = text; shownAt = t; }
    if (plan === 'camp' && t === REACT) order(sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian').map((d) => d.id), entity('road-cut').pos);
    if (plan === 'beyond' && t === shownAt + REACT) {
      if (/last group crosses/.test(line)) order(sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian').map(d => d.id), entity('aid-station').pos);
      if (/rear guard can fall back/.test(line)) order(sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian').map(d => d.id), entity('road-west').pos);
      const active = PASSES.filter(pass => pass.name.test(line));
      const assigned = new Set<number>();
      const assignments = new Map<string, number>();
      for (const pass of active) {
        const name = pass.id === 'road-cut' ? 'road' : pass.id.replace('-pass', '');
        const existing = fronts.findIndex((front, i) => front === name && !assigned.has(i));
        if (existing >= 0) { assignments.set(pass.id, existing); assigned.add(existing); }
      }
      for (const pass of active) {
        const name = pass.id === 'road-cut' ? 'road' : pass.id.replace('-pass', '');
        const target = entity(`${name}-mouth`).pos;
        const index = assignments.get(pass.id) ?? brigades.findIndex((_, i) => !assigned.has(i));
        assigned.add(index);
        fronts[index] = name;
        order(brigades[index]!, target);
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

interface Recording {
  result: MatchResult | null;
  /** Passes some enemy dot came up into. */
  reached: Set<string>;
  /** Enemy dots that got from east of the crest to west of it without going through a pass. */
  overTheCrest: Set<number>;
  /** Each distinct counter value, in the order shown, and the counter's target. */
  counts: number[];
  target: number | undefined;
  /** The tick each objective text was first shown. */
  shownAt: Map<string, number>;
  /** The first tick an enemy dot stood in each road region the pushes set off from. */
  setOffAt: Map<string, number>;
}

let ferried: Recording | undefined;

/** The easy-tier `hold` game, each wounded dot sent to the evacuation line as soon as it arrives, recorded once. */
function ferryOnTime(): Recording {
  if (ferried !== undefined) return ferried;
  const seenOn = new Map<number, string>();
  const eastOfCrest = new Set<number>();
  const firstY = new Map<number, number>();
  const rec: Recording = {
    result: null,
    reached: new Set(),
    overTheCrest: new Set(),
    counts: [],
    target: undefined,
    shownAt: new Map(),
    setOffAt: new Map(),
  };
  let tick = 0;
  rec.result = playLikeAFirstTimer('beyond', 'easy', (sim) => {
    tick++;
    for (const d of sim.dots) {
      if (d.side === 'B' && !firstY.has(d.id)) firstY.set(d.id, d.pos.y);
      // A push sets off by its own road: a follow-up shifting along the east edge to another pass came in by another.
      for (const road of ROADS) if (d.side === 'B' && !rec.setOffAt.has(road) && inRegion(d.pos, road) && Math.abs(firstY.get(d.id)! - entity(road).pos.y) < 20) rec.setOffAt.set(road, tick);
      if (d.side !== 'B') continue;
      // The crest runs north–south and the enemy comes from the east: a dot seen in a
      // pass that is later west of it has come through.
      for (const p of PASS_REGIONS) {
        if (!inRegion(d.pos, p.id)) continue;
        seenOn.set(d.id, p.id);
        rec.reached.add(p.id);
      }
      if (d.pos.x > CREST_EAST) eastOfCrest.add(d.id);
      const pass = PASS_REGIONS.find((p) => p.id === seenOn.get(d.id));
      if (pass === undefined && eastOfCrest.has(d.id) && d.pos.x < CREST_WEST) rec.overTheCrest.add(d.id);
    }
    const objective = sim.getMatchStatus().objective;
    if (objective === undefined) return;
    if (!rec.shownAt.has(objective.text)) rec.shownAt.set(objective.text, tick);
    if (objective.progress !== null) {
      rec.target = objective.progress.target;
      if (rec.counts[rec.counts.length - 1] !== objective.progress.done) rec.counts.push(objective.progress.done);
    }
  });
  ferried = rec;
  return rec;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Ridge mission', { timeout: 120_000 }, () => {
  it('loses a passive garrison to the hunters, one party at a time, inside two minutes', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'medium'));
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'medium' }));
    for (let tick = 0; tick < 120 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'woundedLost' });
  });

  it('calls the friendly wounded rendezvous before their pursuers arrive', () => {
    const { shownAt, setOffAt } = ferryOnTime();

    for (const pass of PASSES) {
      const called = Math.min(...[...shownAt].filter(([text]) => pass.name.test(text)).map(([, tick]) => tick));
      expect(setOffAt.get(pass.road), pass.id).toBeDefined();
      expect(setOffAt.get(pass.road)! - called, pass.id).toBeGreaterThan(0);
    }
  });

  it('walks the wounded resting at the station on to the evacuation line by themselves while no enemy is near', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy'));
    const resting = sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian').map((d) => d.id);
    expect(resting.length).toBeGreaterThan(0);
    for (let t = 0; t < 20 * 60; t++) sim.step(DT);
    expect(sim.dots.filter((d) => resting.includes(d.id))).toEqual([]);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('keeps the wounded resting at the station while an enemy is near it, and walks them on once it is gone', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy'));
    const station = entity('aid-station').pos;
    const resting = () => sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian' && near(d.pos, station, 15));
    let lurker: number | undefined;
    // The first party comes in to the station while one enemy is held 40 from it (out of reach, near enough to
    // keep them there) and every other enemy falls at once; no wounded man is ever hurt.
    for (let t = 0; t < 70 * 60; t++) {
      for (const d of sim.dots) {
        if (d.side === 'A') { d.hp = d.maxHp; continue; }
        lurker ??= d.id;
        if (d.id !== lurker) d.hp = -1000;
        else { d.pos = { x: station.x + 40, y: station.y }; d.vel = { x: 0, y: 0 }; d.hp = d.maxHp; }
      }
      sim.step(DT);
    }
    const count = resting().length;
    expect(count).toBeGreaterThan(0);
    sim.dots.find((d) => d.id === lurker)!.hp = -1000;
    for (let t = 0; t < 20 * 60; t++) sim.step(DT);
    expect(resting()).toEqual([]);
  });

  it('lets the enemy over the crest only through its passes', () => {
    const { reached, overTheCrest } = ferryOnTime();

    expect(reached.size).toBeGreaterThan(0);
    expect([...overTheCrest]).toEqual([]);
  });

  it('presses every push that gets over the crest on into the fight: none of it turns back east over the crest but after wounded coming in', () => {
    const over = new Set<number>();
    const turnedBack = new Set<number>();
    playRidge('ferry', 'medium', (sim) => {
      const woundedEast = sim.dots.some((d) => d.side === 'A' && d.role === 'civilian' && d.pos.x > CREST_WEST);
      // The pushes hunt; the enemy's own army (free to fall back to its anchor) is not a push.
      for (const d of sim.dots) {
        if (d.side !== 'B' || d.hunter === undefined) continue;
        if (d.pos.x < CREST_WEST) over.add(d.id);
        else if (d.pos.x > CREST_EAST && over.has(d.id) && !woundedEast) turnedBack.add(d.id);
      }
    });

    expect(over.size).toBeGreaterThan(5);
    expect([...turnedBack]).toEqual([]);
  });

  it('keeps each wave of wounded out of our hands until they are over the ridge', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy'));
    sim.step(DT);
    const known = new Set(sim.dots.map((d) => d.id));
    const arrivals: { tick: number; pos: Vec2; side: string; id: number }[] = [];
    let ordered: { id: number; from: Vec2 } | null = null;
    let carriedOn: boolean | null = null;
    for (let tick = 1; tick < 120 * 60 && sim.getMatchResult() === null; tick++) {
      for (const d of sim.dots) d.hp = d.side === 'A' ? d.maxHp : d.hp;
      sim.step(DT);
      for (const d of sim.dots) {
        if (known.has(d.id)) continue;
        known.add(d.id);
        arrivals.push({ tick, pos: { ...d.pos }, side: d.side, id: d.id });
      }
      const fresh = arrivals.find((a) => a.side === 'A');
      if (ordered === null && fresh !== undefined) {
        ordered = { id: fresh.id, from: fresh.pos };
        // An order back along the edge, where its march in never goes.
        applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [fresh.id] }, path: [{ x: 399, y: fresh.pos.y + 40 }] }, sim.navGrid);
      }
      if (ordered !== null && tick === arrivals.find((a) => a.id === ordered!.id)!.tick + 3 * 60) {
        const carried = sim.dots.find((d) => d.id === ordered!.id);
        carriedOn = carried !== undefined && carried.pos.x < ordered.from.x - 8 && Math.abs(carried.pos.y - ordered.from.y) < 10;
      }
    }
    expect(arrivals.some((a) => a.side === 'A')).toBe(true);
    expect(carriedOn, 'the wounded dot ordered away was still marching in 3 s later').toBe(true);
  });

  it('is lost when no one meets the wounded: the enemy runs them down', () => {
    expect(playRidge('ferry', 'medium')).toEqual({ winner: 'B', reason: 'woundedLost' });
  });

  it('keeps a delayed defence in contact, from first contact inside fifteen seconds, with no long gap between calls', () => {
    let observer: PaceObserver | undefined;
    const result = playLikeAFirstTimer('beyond', 'medium', sim => {
      observer ??= new PaceObserver(sim, { world: getScenario('ridge')!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();
    expect.soft(result).toEqual({ winner: 'A', reason: 'evacuated' });
    // Playtest 4 items 1 and 4: one pass per party, so the screens fight one party at a time
    // and the split share is no longer an aim (see design/pace-tension/spec-notes.md).
    expect.soft(metrics.combatFraction).toBeGreaterThanOrEqual(0.15);
    expect.soft(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
    expect.soft(metrics.maxPromptGapSeconds).toBeLessThan(20);
  });

  it('is won on medium by splitting the garrison beyond every friendly party rendezvous, once per call', () => {
    expect(playLikeAFirstTimer('beyond', 'medium')).toEqual({ winner: 'A', reason: 'evacuated' });
  });

  it('is lost on medium when the whole garrison camps on the road cut and the wounded are only walked west', () => {
    expect(playLikeAFirstTimer('camp', 'medium')).toEqual({ winner: 'B', reason: 'woundedLost' });
  });

  it('names the crossing and the party on every call', () => {
    const calls = getScenario('ridge')!.ruleset.triggers.flatMap((t) =>
      /^a-wave-\d+$/.test(t.id) ? t.effects.flatMap((e) => (e.kind === 'setObjective' ? [e.text] : [])) : [],
    );

    expect(calls.length).toBeGreaterThan(0);
    for (const text of calls) expect(text).toMatch(/Party \d+ of \d+.*(north pass|road cut|south pass)/);
  });

  it('is won on easy by meeting each party and getting every wounded man still alive to the marked evacuation line', () => {
    expect(ferryOnTime().result).toEqual({ winner: 'A', reason: 'evacuated' });
  });

  it('counts the wounded to the marked evacuation line against every wounded man coming over the ridge', () => {
    const { counts, target } = ferryOnTime();
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy'));
    const wounded = new Set<number>();
    for (let t = 0; t < 240 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
      sim.step(DT);
      for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian') wounded.add(d.id);
    }

    expect(counts[0]).toBe(0);
    expect(target).toBe(wounded.size);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('numbers each party as it is called, so the player knows how many are still to come', () => {
    const { shownAt } = ferryOnTime();
    const calls = [...shownAt].sort((a, b) => a[1] - b[1]).map(([text]) => /party (\d+) of (\d+)/i.exec(text)).filter((m) => m !== null);

    expect(calls.length).toBeGreaterThan(1);
    calls.forEach((m, i) => {
      expect(Number(m![1])).toBe(i + 1);
      expect(Number(m![2])).toBe(calls.length);
    });
    expect([...shownAt.keys()].find((text) => /^get the wounded/i.test(text))).toMatch(new RegExp(`${calls.length} parties`));
  });

  it('explains that the wounded stop at a blocked pass and walk to shelter on their own', () => {
    const { briefing } = getScenario('ridge')!;
    const calls = [...ferryOnTime().shownAt.keys()].filter((text) => /^party \d/i.test(text));

    expect(calls.length).toBeGreaterThan(1);
    for (const text of calls) expect(text).toMatch(/need a clear crossing/);
    expect(briefing).toMatch(/walk to the station or north picket on their own/);
    expect(briefing).toMatch(/standing in the pass blocks them/i);
  });

  it('counts down on the objective line to the line moving on, warns before it does, and ends there', () => {
    const def = scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const alerts = new Set<string>();
    const deadlines = new Set<string>();
    let endedAt = 0;
    for (let t = 1; t < 400 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
      for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian' && d.pos.x < 300) d.hp = d.maxHp;
      // The wounded are held short of the line, so it moves on without them.
      for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian' && d.pos.x < 115) d.pos = { x: 115, y: d.pos.y };
      sim.step(DT);
      endedAt = t;
      const model = hudViewModel({
        timeRemaining: 60, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false,
        ...hudRules(def), armed: (id) => sim.isTriggerArmed(id), mission: sim.getMatchStatus().objective,
      });
      for (const c of model.mission?.counters ?? []) if (/line moves on in/.test(c.text)) deadlines.add(c.text);
      for (const a of model.alerts) if (/line moves on/.test(a.text)) alerts.add(a.text);
    }

    expect(deadlines.size).toBeGreaterThan(50);
    expect(alerts.size).toBeGreaterThan(0);
    expect(sim.getMatchResult()?.reason).toBe('stranded');
    // The clock starts at the last party's call and runs its full length.
    expect(deadlines.size).toBeLessThanOrEqual(getScenario('ridge')!.ruleset.timers.find(t => t.id === 'line')!.startTicks / 60 + 1);
    expect(endedAt).toBeGreaterThan(getScenario('ridge')!.ruleset.timers.find(t => t.id === 'line')!.startTicks);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario('ridge')!;
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) =>
        e.kind === 'declareVictory' || e.kind === 'declareDefeat' || e.kind === 'endMatch' ? [e.reason ?? t.id] : [],
      ),
    );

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


describe('Ridge one party at a time (playtest 4)', { timeout: 120_000 }, () => {
  it('opens at most one new front in any 20 seconds and never has more than two wounded parties under attack', () => {
    let fronts: FrontObserver | undefined;
    const result = playLikeAFirstTimer('beyond', 'medium', sim => { fronts ??= new FrontObserver(sim); fronts.sample(); });
    expect.soft(result?.winner).toBe('A');
    expect(fronts!.maxOpenedWithin(20)).toBeLessThanOrEqual(1);
    expect(fronts!.maxLive).toBeLessThanOrEqual(2);
  });

  /** When each party is called, with the defence either cutting every pursuer down at once or never fighting. */
  function partyCalls(defence: 'instant' | 'none'): { calls: number[]; clearAt: number[] } {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'medium'));
    const calls: number[] = [];
    const clearAt: number[] = [];
    let line = '';
    let hunted = false;
    for (let tick = 0; tick < 200 * 60 && sim.getMatchResult() === null; tick++) {
      for (const d of sim.dots) {
        if (d.side === 'A') d.hp = d.maxHp;
        else if (defence === 'instant' && d.role !== 'civilian') d.hp = -1000;
      }
      sim.step(DT);
      const text = sim.getMatchStatus().objective?.text ?? '';
      if (text !== line && /^Party \d+ of/.test(text)) calls.push(sim.getElapsed());
      line = text;
      const enemies = sim.dots.some(d => d.side === 'B' && d.role !== 'civilian');
      if (enemies) hunted = true;
      else if (hunted) { clearAt.push(sim.getElapsed()); hunted = false; }
    }
    return { calls, clearAt };
  }

  it('calls each next party 15 seconds after the field is clear of its hunters', () => {
    const { calls, clearAt } = partyCalls('instant');
    expect(calls.length).toBe(5);
    for (let i = 1; i < calls.length; i++) {
      const clear = clearAt.filter(t => t > calls[i - 1]! && t < calls[i]!).at(-1);
      expect(clear, `party ${i + 1}`).toBeDefined();
      expect.soft(calls[i]! - clear!, `party ${i + 1}`).toBeCloseTo(15, 0);
    }
  });

  it('calls the next party 30 seconds after the last at most, and never sooner than 20 seconds, when the hunters are not beaten', () => {
    const { calls } = partyCalls('none');
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < calls.length; i++) expect.soft(calls[i]! - calls[i - 1]!, `party ${i + 1}`).toBeGreaterThanOrEqual(20 - 1e-6);
    expect.soft(calls[1]! - calls[0]!).toBeCloseTo(30, 0);
  });
});

describe('Ridge orders say how, and what comes next (playtest 5)', () => {
  function said(seconds: number): string[] {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('ridge')!, 3, 'easy'));
    for (let t = 0; t < seconds * 60 && sim.getMatchResult() === null; t++) sim.step(1 / 60);
    return sim.getDialogue().map(e => e.lines.map(l => l.text).join(' '));
  }

  it('opens on the goal: every one of the wounded to the evacuation line', () => {
    expect(said(0.1)[0]).toMatch(/Get all the wounded to the west evacuation line/);
  });

  it('names the two rest stops and says when the wounded can walk on', () => {
    const parties = said(200).filter(text => /[Ww]ounded on the/.test(text));
    expect(parties.length).toBeGreaterThan(1);
    expect(parties[0]).toMatch(/station.*walk on to the line once no enemy is near/i);
    const north = parties.find(text => /north pass/.test(text));
    expect(north).toMatch(/north picket.*walk on to the line once no enemy is near/i);
  });

  it('says how strong the chase behind each party is, never where it comes from', () => {
    const parties = said(200).filter(text => /[Ww]ounded on the/.test(text));
    expect(parties.length).toBeGreaterThan(1);
    for (const text of parties) expect(text).toMatch(/(small company|full company|big column)/i);
  });

  it('says where the relief hunters are going: up to the road cut, not waiting at the station', () => {
    const relief = said(32).find(text => /Six more hunters/.test(text));
    expect(relief).toMatch(/road cut/);
    expect(relief).not.toMatch(/at the station/);
  });
});

describe('ridge: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('ridge', { overrun: /all our fighters/i,
    goal: /get all the wounded to the west evacuation line/i,
    woundedLost: /lose five wounded.*fail/i,
    stranded: /before it leaves.*55 seconds.*last party/i,
  }));
  it('never talks about controls', () => expectNoControlWords('ridge'));
});
