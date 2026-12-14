import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, DialogueEntry, MatchResult, ObjectiveProgress, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { FogField } from '../render/fog';
import { hudViewModel } from '../render/hud';
import { trainCars } from '../render/trains';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'harbor';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 8;
/** The `shift` plan's standing guard on the mole, and how many go there while the objective line calls boats. */
const MOLE_PICKET = 4;
const MOLE_CALLED = 14;
/** The fewest the `shift` plan leaves on the quay when it sends the main body to the mole. */
const QUAY_KEEP = 6;
/** How long before boats land on the mole the objective line must have called them. */
const LANDING_WARNING_SECONDS = 15;
/** Where the mole party stands when no enemy is ashore: on the mole just in front of the refugees, towards the mole head. */
const MOLE_POST: Vec2 = { x: 110, y: 132 };
/** Open ground in the fish market, well away from the mole. */
const FISH_MARKET: Vec2 = { x: 140, y: 50 };

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Harbor map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

function near(p: Vec2, q: Vec2, within: number): boolean {
  return Math.hypot(p.x - q.x, p.y - q.y) <= within;
}

function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  if (r.radius !== undefined) return near(p, r.pos, r.radius);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

function ownerOf(sim: Simulation, pointId: string): string | null {
  return sim.capturePoints.find((p) => p.id === pointId)!.owner;
}

function objectiveText(sim: Simulation): string {
  return sim.getMatchStatus().objective?.text ?? '';
}

function isGateObjective(sim: Simulation): boolean {
  return /retake the land gate/i.test(objectiveText(sim));
}

/** Whether the objective line is calling a landing on the mole. */
function callsBoats(text: string): boolean {
  return /mole/i.test(text);
}

/** Whether any enemy dot is ashore on the mole. */
function landed(sim: Simulation): boolean {
  return sim.dots.some((d) => d.side === 'B' && (inRegion(d.pos, 'mole') || inRegion(d.pos, 'mole-head')));
}

/** The enemy dot nearest `target` for which `where` holds, else `fallback`. */
function clearingTarget(sim: Simulation, target: Vec2, where: (p: Vec2) => boolean, fallback: Vec2): Vec2 {
  let best: Vec2 = fallback;
  let bestD = Infinity;
  for (const d of sim.dots) {
    const dist = Math.hypot(d.pos.x - target.x, d.pos.y - target.y);
    if (d.side === 'B' && where(d.pos) && dist < bestD) {
      bestD = dist;
      best = d.pos;
    }
  }
  return { x: best.x, y: best.y };
}

/**
 * The refugees are never ordered, except in the `hide-*` plans. Fighters' orders are re-aimed
 * every half second: a mole party clears the mole in front of the refugees and everyone else
 * clears the quay; once the objective turns to the Land Gate, every fighter (the relief
 * included) clears the gate.
 * - `shift`: a picket of `MOLE_PICKET` on the mole, `MOLE_CALLED` while the objective line calls
 *   boats or the enemy is ashore on the mole.
 * - `quay-only`: no one on the mole.
 * - `all-mole`: every fighter on the mole until the relief.
 * - `hide-refugees`: as `shift`, but the refugees walk off the mole into the fish market at once.
 * - `hide-and-return`: as `hide-refugees`, and the refugees walk back to the mole once the relief lands.
 * - `dig-in`: as `shift`, but after the relief everyone clears the quay instead.
 * - `gate-first`: every fighter clears the Land Gate from the start.
 * The game stops at a result, or when `watch` (which sees the sim after every tick) returns true.
 */
type Plan = 'shift' | 'quay-only' | 'all-mole' | 'hide-refugees' | 'hide-and-return' | 'dig-in' | 'gate-first';

/** How many fighters `plan` keeps on the mole before the relief. */
function moleParty(plan: Plan, sim: Simulation, fighters: number): number {
  switch (plan) {
    case 'shift':
    case 'dig-in':
    case 'hide-refugees':
    case 'hide-and-return':
      return callsBoats(objectiveText(sim)) || landed(sim) ? Math.min(MOLE_CALLED, fighters - QUAY_KEEP) : MOLE_PICKET;
    case 'all-mole':
      return fighters;
    default:
      return 0;
  }
}

function play(plan: Plan, tier: AiTier = 'easy', watch?: (sim: Simulation, tick: number) => boolean | void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const quay = entity('quay');
  const gate = entity('gate');
  const mole = entity('mole');
  const onMole = new Set<number>();
  const hiding = plan === 'hide-refugees' || plan === 'hide-and-return';
  const fightersOf = (): typeof sim.dots => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    const fighters = fightersOf();
    const countering = isGateObjective(sim);
    if (t === 0 && hiding) {
      const refugees = sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian').map((d) => d.id);
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: refugees }, path: [FISH_MARKET] });
    }
    // Back to the ships at the mole once the relief is in.
    if (plan === 'hide-and-return' && t % 30 === 0 && countering) {
      const refugees = sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian').map((d) => d.id);
      if (refugees.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: refugees }, path: [mole.pos] });
    }
    if (t % 30 === 0) {
      const ids = fighters.map((d) => d.id);
      if (plan === 'gate-first' || (countering && plan !== 'dig-in')) {
        const to = clearingTarget(sim, gate.pos, (p) => near(p, gate.pos, gate.radius! + 6), gate.pos);
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids }, path: [to] });
      } else {
        for (const id of [...onMole]) if (!fighters.some((d) => d.id === id)) onMole.delete(id);
        const want = countering ? 0 : moleParty(plan, sim, fighters.length);
        const fromMole = (d: { pos: Vec2 }): number => Math.hypot(d.pos.x - mole.pos.x, d.pos.y - mole.pos.y);
        const party = fighters.filter((d) => onMole.has(d.id)).sort((a, b) => fromMole(a) - fromMole(b));
        for (const d of party.slice(want)) onMole.delete(d.id);
        const free = fighters.filter((d) => !onMole.has(d.id)).sort((a, b) => fromMole(a) - fromMole(b));
        for (const d of free.slice(0, Math.max(0, want - onMole.size))) onMole.add(d.id);
        if (onMole.size > 0) {
          const to = clearingTarget(sim, mole.pos, (p) => inRegion(p, 'mole') || inRegion(p, 'mole-head'), MOLE_POST);
          driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...onMole] }, path: [to] });
        }
        const rest = ids.filter((id) => !onMole.has(id));
        const to = clearingTarget(sim, quay.pos, (p) => near(p, quay.pos, quay.radius! + 6), quay.pos);
        if (rest.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: rest }, path: [to] });
      }
    }
    driver.runFrame(sim, DT, 1);
    if (watch?.(sim, t) === true) break;
  }
  return sim.getMatchResult();
}

interface Sample {
  gate: string | null;
  /** Player fighters standing on the Land Gate. */
  onGate: number;
  refugees: number;
  gateObjective: boolean;
  /** The objective line. */
  line: string;
  /** Enemy dots on the mole head, where the boats land. */
  landed: number;
}

interface Recording {
  result: MatchResult | null;
  /** One sample per tick. */
  samples: Sample[];
}

/** Play `plan` on easy, recording what the objective line, the refugees and the enemy did. */
function record(plan: Plan, until?: (sim: Simulation) => boolean): Recording {
  const samples: Sample[] = [];
  const result = play(plan, 'easy', (sim) => {
    const enemy = sim.dots.filter((d) => d.side === 'B');
    const line = objectiveText(sim);
    const force = sim.dots.filter((d) => d.side === 'A');
    const gate = entity('gate');
    samples.push({
      gate: ownerOf(sim, 'gate'),
      onGate: force.filter((d) => d.role !== 'civilian' && near(d.pos, gate.pos, gate.radius!)).length,
      refugees: force.filter((d) => d.role === 'civilian').length,
      gateObjective: isGateObjective(sim),
      line,
      landed: enemy.filter((d) => inRegion(d.pos, 'mole-head')).length,
    });
    return until?.(sim);
  });
  return { result, samples };
}

const recordings = new Map<Plan, Recording>();

/** One easy game per plan, recorded once and shared by the tests that read it. */
function recorded(plan: Plan): Recording {
  if (!recordings.has(plan)) recordings.set(plan, record(plan));
  return recordings.get(plan)!;
}

/** The tick the objective first turned to the Land Gate — the relief's landing. */
function reliefTick(samples: Sample[]): number {
  const at = samples.findIndex((s) => s.gateObjective);
  expect(at).toBeGreaterThan(0);
  return at;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Harbor (Gullhaven) mission', { timeout: 120_000 }, () => {
  it('counts the refugees on the line against all refugees there are', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('harbor')!, 3, 'easy'));
    const people = new Set<number>();
    const targets = new Set<number | undefined>();
    for (let t = 0; t < 110 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
      sim.step(1 / 60);
      for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian') people.add(d.id);
      const objective = sim.getMatchStatus().objective;
      for (const c of [objective?.progress, ...(objective?.also ?? [])]) if (c?.label === 'away') targets.add(c.target);
    }

    expect(people.size).toBeGreaterThan(0);
    expect([...targets]).toEqual([people.size]);
  });

  it('is won on easy by shifting the main body between the quay and the mole as the boats are called, then retaking the Land Gate', () => {
    expect(recorded('shift').result).toEqual({ winner: 'A', reason: 'tideTurned' });
  });

  it('is lost when no one guards the mole against the landings', () => {
    expect(recorded('quay-only').result).toEqual({ winner: 'B', reason: 'refugeesLost' });
  });

  it('is lost against the medium AI when the whole garrison guards the mole and the columns take the quay', () => {
    expect(play('all-mole', 'medium')).toEqual({ winner: 'B', reason: 'quayLost' });
  });

  it('is lost when the force digs in on the quay after the relief instead of retaking the Land Gate', () => {
    expect(recorded('dig-in').result).toEqual({ winner: 'B', reason: 'regrouped' });
  });

  it('keeps the Land Gate out of the player’s hands before the relief, even with the force standing on it', () => {
    const { samples } = record('gate-first', isGateObjective);
    const standing = samples.filter((s) => !s.gateObjective && s.onGate >= 5).length;

    expect(standing).toBeGreaterThanOrEqual(3 * 60);
    expect(samples.filter((s) => !s.gateObjective).some((s) => s.gate === 'A')).toBe(false);
  });

  it('keeps the sea the boats come over always in sight, with no one of ours near the water', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const scenery = def.map!.presentation?.scenery ?? [];
    const boats = scenery.flatMap((s) => (s.kind === 'train' && s.vehicle === 'boat' ? [s] : []));
    // Where the boats come in over the open sea, short of the mole head.
    const approach = boats.flatMap((b) => b.points.slice(0, -1)).filter((p) => p.x >= 0 && p.y >= 0);

    expect(approach.length).toBeGreaterThan(0);
    const fog = new FogField({ world: def.map!.bounds, localTeam: 'A' });
    fog.update([], [], sim.regions);
    for (const p of approach) expect(fog.stateAtPoint(p), `${p.x},${p.y}`).toBe('clear');
  });

  it('brings every landing on the mole, and the relief, in by boat: a boat stands at the mole head as each comes ashore', () => {
    const scenario = getScenario(ID)!;
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'easy'));
    const boats = (scenario.map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'train' && s.vehicle === 'boat' ? [s] : []));
    const head = entity('mole-head').pos;
    const atHead = () => boats.some((b) => trainCars(b, sim.getTimerRun(b.timerId)).some((h) => near(h.pos, head, 25)));
    const ashore: number[] = [];
    const seen: boolean[] = [];
    let before = 0;

    for (let t = 1; t <= 104 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'A') d.hp = d.maxHp;
      sim.step(DT);
      // A landing or the relief comes ashore wherever new dots appear at the mole head.
      const fresh = sim.dots.filter((d) => d.id > before && near(d.pos, head, 12));
      if (fresh.length > 0 && (ashore.length === 0 || t - ashore.at(-1)! > 120)) {
        ashore.push(t);
        seen.push(atHead());
      }
      before = Math.max(before, ...sim.dots.map((d) => d.id));
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
    }

    expect(seen.length).toBeGreaterThan(0);
    expect(seen).not.toContain(false);
  });

  it('lands the relief and takes the refugees off on the ships', () => {
    const { samples } = recorded('dig-in');
    const relief = reliefTick(samples);

    expect(samples.length).toBeGreaterThan(relief + 60);
    expect(samples[relief - 60]!.refugees).toBeGreaterThan(0);
    expect(samples[relief + 60]!.refugees).toBe(0);
  });

  it('takes the refugees off only at the mole: those hidden in the town and never brought back are left behind', () => {
    const { samples, result } = recorded('hide-refugees');
    const relief = reliefTick(samples);

    expect(samples[relief - 60]!.refugees).toBeGreaterThan(0);
    expect(samples[relief + 60]!.refugees).toBe(samples[relief - 60]!.refugees);
    expect(result).toEqual({ winner: 'B', reason: 'leftBehind' });
  });

  it('is won by hiding the refugees in the town and walking them back to the ships at the mole when the relief lands', () => {
    expect(play('hide-and-return', 'medium')).toEqual({ winner: 'A', reason: 'tideTurned' });
  });

  it('calls each landing on the mole before the relief on the objective line well ahead', () => {
    const { samples } = recorded('shift');
    const relief = reliefTick(samples);
    const landings = samples.flatMap((s, t) => (t > 0 && t < relief && s.landed > 0 && samples[t - 1]!.landed === 0 ? [t] : []));

    expect(landings.length).toBeGreaterThan(0);
    for (const at of landings) {
      expect(callsBoats(samples[at - LANDING_WARNING_SECONDS * 60]!.line), `landing at ${at / 60} s`).toBe(true);
    }
  });

  it('has the boats of each landing in sight at sea from the moment it is called, one boat for every two or so men', () => {
    const scenario = getScenario(ID)!;
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
    const boats = (scenario.map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'train' && s.vehicle === 'boat' ? [s] : []));
    const { width, height } = scenario.map.bounds;
    const head = entity('mole-head').pos;
    const atSea = (): number => boats.reduce((n, b) => n + trainCars(b, sim.getTimerRun(b.timerId))
      .filter((h) => h.pos.x >= 0 && h.pos.x <= width && h.pos.y >= 0 && h.pos.y <= height && !near(h.pos, head, 12)).length, 0);
    let line = '';
    const called: number[] = [];
    for (let t = 1; t <= 80 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'A') d.hp = d.maxHp;
      sim.step(DT);
      const now = objectiveText(sim);
      // One second after the call: the boats have rowed onto the sheet.
      if (/^enemy boats.*mole/i.test(now) && now !== line) called.push(t + 60);
      if (called.at(-1) === t) expect(atSea(), `call at ${t / 60} s`).toBeGreaterThanOrEqual(2);
      line = now;
      for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
    }
    expect(called).toHaveLength(3);
  });

  it('spreads the refugees along the mole, so a landing reaches them one at a time', () => {
    const refugees = getScenario(ID)!.map.entities.flatMap((e) => (e.kind === 'unit' && e.role === 'civilian' ? [e.pos] : []));
    for (const p of refugees) expect(inRegion(p, 'mole')).toBe(true);
    const xs = refugees.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThanOrEqual(50);
  });

  it('loses no refugee to a landing before its boats have been in sight for the whole warning', () => {
    let called = -1;
    let firstLoss = -1;
    play('quay-only', 'medium', (sim, t) => {
      if (called < 0 && /^enemy boats.*mole/i.test(objectiveText(sim))) called = t;
      if (firstLoss < 0 && sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian').length < 12) firstLoss = t;
    });
    expect(called).toBeGreaterThan(0);
    expect(firstLoss - called).toBeGreaterThanOrEqual(LANDING_WARNING_SECONDS * 60);
  });

  it('counts the quay on every line from the start until the relief', () => {
    const lines: ObjectiveProgress[][] = [];
    play('shift', 'easy', (sim) => {
      const objective = sim.getMatchStatus().objective;
      if (objective !== undefined && !isGateObjective(sim)) lines.push([...(objective.progress === null ? [] : [objective.progress]), ...(objective.also ?? [])]);
    });
    expect(lines.length).toBeGreaterThan(0);
    for (const cs of lines) expect(cs.find((c) => /quay/i.test(c.label ?? ''))).toBeDefined();
  });

  it('tells the player in the briefing that the refugees may shelter in the town but board only at the mole', () => {
    expect(getScenario(ID)!.briefing).toMatch(/refugees can shelter in port.*return to the mole to board/i);
  });

  it('counts on every line the refugees lost, and after the relief the enemy regrouping', () => {
    const before: { text: string; counters: ObjectiveProgress[] }[] = [];
    const after: ObjectiveProgress[][] = [];
    play('shift', 'easy', (sim) => {
      const objective = sim.getMatchStatus().objective;
      if (objective === undefined) return;
      const counters = [...(objective.progress === null ? [] : [objective.progress]), ...(objective.also ?? [])];
      if (isGateObjective(sim)) after.push(counters);
      else before.push({ text: objective.text, counters });
    });
    expect(before.length).toBeGreaterThan(0);
    for (const { text, counters } of before) expect(counters.find((c) => /lost/i.test(c.label ?? '')), text).toBeDefined();
    expect(after.length).toBeGreaterThan(1);
    for (const cs of after) expect(cs.find((c) => /lost/i.test(c.label ?? ''))).toBeDefined();
    const regroup = after.map((cs) => cs.find((c) => /regroup/i.test(c.label ?? '')));
    expect(regroup[0]?.done).toBe(0);
    expect(regroup.at(-1)?.done).toBeGreaterThan(0);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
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

describe('Harbor (Gullhaven) pace', { timeout: 240_000 }, () => {
  /** Runs the mission with no orders at all past `opening`, which may order once on the first tick. */
  function standStill(tier: AiTier, opening?: (sim: Simulation, driver: SinglePlayerDriver) => void): { sim: Simulation; result: MatchResult | null } {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }));
    opening?.(sim, driver);
    for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) driver.runFrame(sim, DT, 1);
    return { sim, result: sim.getMatchResult() };
  }

  it('is lost on medium within ninety seconds when nobody moves', () => {
    const { sim, result } = standStill('medium');

    expect(result?.winner).toBe('B');
    expect(sim.getElapsed()).toBeLessThanOrEqual(90);
  });

  it('is lost on medium by the whole garrison parked on the quay', () => {
    const { result } = standStill('medium', (sim, driver) => {
      const ids = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian').map((d) => d.id);
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids }, path: [entity('quay').pos] });
    });

    expect(result?.winner).toBe('B');
  });

  it('sends a landward column ashore at the same moment as every landing on the mole', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const head = entity('mole-head').pos;
    let known = new Set(sim.dots.map((d) => d.id));
    // A landing files out of the mole head over a few seconds, so a landing is every fresh dot
    // within `LANDING_SPAN` ticks of the first one ashore there; the column comes in over its edge at the same moment.
    const LANDING_SPAN = 4 * 60;
    const beats: { at: number; mole: number; land: number }[] = [];
    for (let t = 0; t < 88 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) if (d.side === 'A') d.hp = d.maxHp;
      sim.step(DT);
      const fresh = sim.dots.filter((d) => d.side === 'B' && !known.has(d.id));
      const mole = fresh.filter((d) => near(d.pos, head, 12)).length;
      const land = fresh.length - mole;
      const open = beats.at(-1);
      if (open !== undefined && t - open.at <= LANDING_SPAN) {
        open.mole += mole;
        open.land += land;
      } else if (fresh.length > 0) beats.push({ at: t, mole, land });
      known = new Set(sim.dots.map((d) => d.id));
    }
    const landings = beats.filter((b) => b.mole > 0);

    expect(landings.length).toBe(3);
    for (const b of landings) expect(b.land).toBeGreaterThan(0);
  });

  it('brings fishers ashore at the mole head mid-hold, under the player\'s orders', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const start = new Set(sim.dots.filter((d) => d.side === 'A').map((d) => d.id));
    for (let t = 0; t < 50 * 60; t++) {
      for (const d of sim.dots) if (d.side === 'A') d.hp = d.maxHp;
      sim.step(DT);
    }
    const fishers = sim.dots.filter((d) => d.side === 'A' && !start.has(d.id) && d.role !== 'civilian');

    expect(fishers.length).toBeGreaterThan(0);
    expect(fishers.every((d) => d.scripted !== true)).toBe(true);
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    let observer: PaceObserver | null = null;
    play('shift', 'easy', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });
});

describe('harbor dialogue', () => {
  it('opens with a pausing spoken order from the cast that rings the first place to go', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('harbor')!, 1, 'medium'));
    sim.step(1 / 60);
    const [opening] = sim.getDialogue();
    expect(opening).toMatchObject({ order: true, pause: true, target: { pointId: 'quay' } });
    expect(opening!.lines[0]!.speaker).toBe('maren');
  });

  // The call that boats are making for the mole is news, not a reason to stop the battle.
  it('calls the first landing over play, without pausing, and rings the mole', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('harbor')!, 1, 'medium'));
    let landing: DialogueEntry | undefined;
    for (let tick = 0; tick < 60 * 30 && landing === undefined; tick++) {
      sim.step(DT);
      landing = sim.getDialogue().find(e => e.tick > 60 && e.target !== null && 'regionId' in e.target && e.target.regionId === 'mole');
    }
    expect(landing!.lines.map(l => l.text).join(' ')).toMatch(/mole.*refugees die/i);
    expect(landing).toMatchObject({ order: true, pause: false, target: { regionId: 'mole' } });
  });
});

describe('harbor: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('harbor', { overrun: /last defender/i, goal: /hold the quay until relief arrives/i, quayLost: /lose the quay/i, refugeesLost: /5 of our 12 refugees/i, leftBehind: /every survivor.*board at the mole/i, regrouped: /45 seconds to retake the Land Gate/i }));
  it('never talks about controls', () => expectNoControlWords('harbor'));
});
