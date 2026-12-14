import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { floodReachable } from '../core/index';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudRules, hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'hillfort';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 7;

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Hillfort map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

/** Our line west of the hillfort. */
const LINE: Vec2 = { x: 50, y: 130 };

function near(p: Vec2, q: Vec2, within: number): boolean {
  return Math.hypot(p.x - q.x, p.y - q.y) <= within;
}

function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

const WORKS = entity('outer-works');
const KEEP = entity('keep');
const WEST_GATE = entity('west-gate-foot');
const OUTER_GATES = ['west-gate-bar', 'south-gate-bar'];

const standing = (sim: Simulation, id: string) => sim.obstacles.some((o) => o.id === id);
const outerBroken = (sim: Simulation) => OUTER_GATES.some((id) => !standing(sim, id));
const rams = (sim: Simulation) => sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian');

type Plan = 'storm' | 'works-only' | 'rush';

/**
 * Play Varnholt headlessly against the AI. Every half second each fighter goes for the
 * enemy nearest it that is within 20 of a ram, or else within 8 of the objective's rim,
 * else onto the objective: the west gate's foot until an outer gate breaks, then the
 * outer works, then — once the inner gate is down — the keep (`storm`); the same but
 * never beyond the outer works (`works-only`); or the same until an outer gate breaks,
 * then straight for the keep, never waiting for the rams at the inner gate (`rush`).
 */
function play(plan: Plan, tier: AiTier = 'easy', watch?: (sim: Simulation) => void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (t % 30 === 0) {
      const gateDown = !standing(sim, 'inner-gate');
      const breached = outerBroken(sim);
      const goal = (plan === 'rush' && breached) || (plan === 'storm' && gateDown) ? KEEP : breached ? WORKS : { ...WEST_GATE, radius: 10 };
      const ours = rams(sim);
      const threats = sim.dots.filter((e) => e.side === 'B' && (ours.some((r) => near(e.pos, r.pos, 20)) || near(e.pos, goal.pos, goal.radius! + 8)));
      const fighters = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
      const escortTargets = new Map<number, Vec2>();
      if (!gateDown && plan !== 'rush') {
        for (const ram of ours) {
          const escort = fighters.filter(f => !escortTargets.has(f.id))
            .sort((a, b) => Math.hypot(a.pos.x - ram.pos.x, a.pos.y - ram.pos.y) - Math.hypot(b.pos.x - ram.pos.x, b.pos.y - ram.pos.y)).slice(0, 3);
          for (const soldier of escort) escortTargets.set(soldier.id, ram.pos);
        }
      }
      for (const f of fighters) {
        let target: Vec2 = escortTargets.get(f.id) ?? goal.pos;
        let best = Infinity;
        for (const e of (plan === 'rush' && breached) || escortTargets.has(f.id) ? [] : threats) {
          const dist = Math.hypot(e.pos.x - f.pos.x, e.pos.y - f.pos.y);
          if (dist < best) {
            best = dist;
            target = e.pos;
          }
        }
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [f.id] }, path: [target] });
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

interface Recording {
  result: MatchResult | null;
  outerBrokenAt: number | null;
  worksFellAt: number | null;
  gateDownAt: number | null;
  /** Tick an enemy wave first came through the north gate. */
  northGateAt: number | null;
  /** Ticks a ram stood at a standing gate (outer, inner), and of those the ticks its battering clock was on the objective line. */
  atGate: { outer: number; inner: number };
  clockShown: { outer: number; inner: number };
  /** Tick the first fighter of ours that came onto the field after the start did. */
  reserveAt: number | null;
  /** Whether the ground reached the outer works, and the keep, from our line on the first tick, when the outer gate broke and when the inner gate broke. */
  worksReachable: { atStart: boolean | null; outerBroken: boolean | null };
  keepReachable: { atStart: boolean | null; gateDown: boolean | null };
}

function reachableOn(sim: Simulation, to: Vec2): boolean {
  const { width, height } = getScenario(ID)!.map.bounds;
  return floodReachable(width, height, sim.obstacles, [LINE, to], 1, 0.5);
}

let stormed: Recording | undefined;
function stormOnEasy(): Recording {
  if (stormed !== undefined) return stormed;
  const rec: Recording = {
    result: null,
    outerBrokenAt: null,
    worksFellAt: null,
    gateDownAt: null,
    northGateAt: null,
    atGate: { outer: 0, inner: 0 },
    clockShown: { outer: 0, inner: 0 },
    reserveAt: null,
    worksReachable: { atStart: null, outerBroken: null },
    keepReachable: { atStart: null, gateDown: null },
  };
  const garrison = new Set<number>();
  const fighters = new Set<number>();
  let tick = 0;
  rec.result = play('storm', 'easy', (sim) => {
    tick++;
    if (tick === 1) {
      for (const d of sim.dots) if (d.side === 'B') garrison.add(d.id);
      for (const d of sim.dots) if (d.side === 'A' && d.role !== 'civilian') fighters.add(d.id);
      rec.worksReachable.atStart = reachableOn(sim, WORKS.pos);
      rec.keepReachable.atStart = reachableOn(sim, KEEP.pos);
    }
    for (const d of sim.dots) {
      if (d.side === 'A' && d.role !== 'civilian' && !fighters.has(d.id)) {
        fighters.add(d.id);
        rec.reserveAt ??= tick;
      }
    }
    const text = sim.getMatchStatus().objective?.text;
    const ours = rams(sim);
    if (!outerBroken(sim) && ours.some((d) => inRegion(d.pos, 'west-gate-foot') || inRegion(d.pos, 'south-gate-foot'))) {
      rec.atGate.outer++;
      if (/ram is at the (west|south) gate/i.test(text ?? '')) rec.clockShown.outer++;
    }
    if (standing(sim, 'inner-gate') && ours.some((d) => inRegion(d.pos, 'inner-gate-foot'))) {
      rec.atGate.inner++;
      if (/ram is at the inner gate/i.test(text ?? '')) rec.clockShown.inner++;
    }
    if (rec.outerBrokenAt === null && outerBroken(sim)) {
      rec.outerBrokenAt = tick;
      rec.worksReachable.outerBroken = reachableOn(sim, WORKS.pos);
    }
    if (rec.worksFellAt === null && sim.capturePoints.find((p) => p.id === 'outer-works')!.owner === 'A') rec.worksFellAt = tick;
    if (rec.gateDownAt === null && !standing(sim, 'inner-gate')) {
      rec.gateDownAt = tick;
      rec.keepReachable.gateDown = reachableOn(sim, KEEP.pos);
    }
    if (rec.northGateAt === null && sim.dots.some((d) => d.side === 'B' && !garrison.has(d.id) && inRegion(d.pos, 'north-gate'))) {
      rec.northGateAt = tick;
    }
  });
  stormed = rec;
  return rec;
}

describe('Varnholt Hillfort mission', { timeout: 180_000 }, () => {
  it('is won against the easy AI by bringing the rams through an outer gate, taking the works, breaking the inner gate and storming the keep', () => {
    expect(stormOnEasy().result).toEqual({ winner: 'A', reason: 'fortTaken' });
  });

  it('is lost at nightfall when the force never goes beyond the outer works', () => {
    expect(play('works-only')).toEqual({ winner: 'B', reason: 'nightfall' });
  });

  it('runs in three stages: an outer gate, the outer works, the inner gate', () => {
    const { outerBrokenAt, worksFellAt, gateDownAt } = stormOnEasy();

    expect(outerBrokenAt).not.toBeNull();
    expect(worksFellAt).not.toBeNull();
    expect(gateDownAt).not.toBeNull();
    expect(worksFellAt!).toBeGreaterThan(outerBrokenAt!);
    expect(gateDownAt!).toBeGreaterThan(worksFellAt!);
  });

  it('shuts the outer works until an outer gate breaks, and the keep until the inner gate does', () => {
    const { worksReachable, keepReachable } = stormOnEasy();

    expect(worksReachable).toEqual({ atStart: false, outerBroken: true });
    expect(keepReachable).toEqual({ atStart: false, gateDown: true });
  });

  it('counter-attacks through the north gate, and only once an outer gate has fallen', () => {
    const { outerBrokenAt, northGateAt } = stormOnEasy();

    expect(northGateAt).not.toBeNull();
    expect(northGateAt!).toBeGreaterThan(outerBrokenAt!);
  });

  it('brings our reserve up once an outer gate has fallen', () => {
    const { reserveAt, outerBrokenAt } = stormOnEasy();

    expect(reserveAt).not.toBeNull();
    expect(reserveAt!).toBeGreaterThanOrEqual(outerBrokenAt!);
  });

  it('keeps the gates shut while no ram reaches them, sending fresh rams up when they are cut down, and is lost once the last are, warned amber then red on the HUD', () => {
    const rules = hudRules(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    const warned: string[] = [];
    let outerDown = false;
    let closeToGate = false;
    const seen = new Set<number>();
    const feet = ['west-gate-foot', 'south-gate-foot'].map((f) => entity(f).pos);
    const result = play('storm', 'easy', (sim) => {
      for (const d of rams(sim)) {
        seen.add(d.id);
        if (feet.some((f) => near(d.pos, f, 25))) {
          closeToGate = true;
          d.hp = -1000;
        }
      }
      if (outerBroken(sim)) outerDown = true;
      if (sim.getMatchResult() !== null) return;
      const { alerts } = hudViewModel({
        timeRemaining: 60, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false,
        mission: sim.getMatchStatus().objective, ...rules, armed: (id) => sim.isTriggerArmed(id),
      });
      for (const a of alerts) if (/rams? lost/.test(a.text) && warned.at(-1) !== a.level) warned.push(a.level);
    });

    expect(closeToGate).toBe(true);
    expect(outerDown).toBe(false);
    expect(seen.size).toBeGreaterThan(2);
    expect(result).toEqual({ winner: 'B', reason: 'ramsLost' });
    expect(warned).toEqual(['warn', 'danger']);
  });

  it('keeps the battering clock on the objective line while a ram is at a standing gate', () => {
    const { atGate, clockShown: shown } = stormOnEasy();

    expect(atGate.outer).toBeGreaterThan(0);
    expect(atGate.inner).toBeGreaterThan(0);
    expect(shown.outer).toBeGreaterThanOrEqual(atGate.outer - 2);
    expect(shown.inner).toBeGreaterThanOrEqual(atGate.inner - 2);
  });

  it('keeps the rams lost on every objective line until the inner gate is down', () => {
    const without = new Set<string>();
    let lines = 0;
    play('storm', 'easy', (sim) => {
      if (!sim.obstacles.some((o) => o.id === 'inner-gate')) return;
      const objective = sim.getMatchStatus().objective;
      if (objective === undefined) return;
      lines++;
      if (![objective.progress, ...(objective.also ?? [])].some((c) => /lost/i.test(c?.label ?? ''))) without.add(objective.text);
    });

    expect(lines).toBeGreaterThan(0);
    expect([...without]).toEqual([]);
  });

  it('cannot be stormed without the rams: a force that goes through the outer gate straight for the keep never stands on it while the inner gate holds', () => {
    let atTheRing = false;
    let onKeepEarly = false;
    play('rush', 'easy', (sim) => {
      if (!standing(sim, 'inner-gate')) return;
      const ours = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
      if (ours.some((d) => near(d.pos, KEEP.pos, 50))) atTheRing = true;
      if (ours.some((d) => near(d.pos, KEEP.pos, KEEP.radius!))) onKeepEarly = true;
    });

    expect(atTheRing).toBe(true);
    expect(onKeepEarly).toBe(false);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('is lost on medium within two minutes while unattended rams wait for their escort', () => {
    const def = scenarioMatchDefinition(getScenario('hillfort')!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }));
    for (let t = 0; t < 120 * 60 && sim.getMatchResult() === null; t++) driver.runFrame(sim, 1 / 60, 1);

    expect(sim.getMatchResult()).toMatchObject({ winner: 'B', reason: 'ramsLost' });
    expect(sim.getElapsed()).toBeLessThanOrEqual(120);
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    let observer: PaceObserver | null = null;
    play('storm', 'easy', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario('hillfort')!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) => (e.kind === 'declareVictory' ? [e.reason ?? t.id] : [])),
    );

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


describe('playtest 4 Hillfort ram guidance', () => {
  it.each(['initial approach', 'inner gate'] as const)('waits for departure on the %s route, launches with one soldier, then keeps moving after the soldier leaves', (stage) => {
    const original = getScenario('hillfort')!;
    const scenario = {
      ...original,
      map: { ...original.map, entities: original.map.entities.filter(e => !(e.kind === 'unit' && e.side === 'B') && !(stage === 'inner gate' && e.id === 'west-gate-bar')) },
      ruleset: {
        ...original.ruleset,
        triggers: original.ruleset.triggers.filter(t => t.id === 'a-brief' || (stage === 'inner gate' && t.id === 'a-z-rams-on'))
          .map(t => t.id === 'a-z-rams-on' ? { ...t, enabled: true } : t),
      },
    };
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
    for (const d of sim.dots) if (d.side === 'A' && d.role !== 'civilian') d.pos = { x: 20, y: 20 };
    sim.step(DT);
    const engine = rams(sim)[0]!;
    engine.pos = stage === 'inner gate' ? { ...WEST_GATE.pos } : { x: 66, y: 127 };
    sim.step(DT);
    const before = { ...engine.pos };
    for (let t = 0; t < 2 * 60; t++) sim.step(DT);
    expect(near(engine.pos, before, 0.1)).toBe(true);
    const guard = sim.dots.find(d => d.side === 'A' && d.role !== 'civilian')!;
    guard.pos = { x: engine.pos.x - 2, y: engine.pos.y };
    sim.step(DT);
    expect(near(engine.pos, before, 0.001)).toBe(false);
    expect(sim.getEscortRings().some(r => near(r.pos, engine.pos, 0.1))).toBe(false);
    const launched = { ...engine.pos };
    guard.pos = { x: 20, y: 20 };
    for (let t = 0; t < 60; t++) sim.step(DT);
    expect(near(engine.pos, launched, 1)).toBe(false);
  });

  it('keeps the ram losses visible after the inner gate has broken', () => {
    let observed = false;
    play('storm', 'easy', sim => {
      if (standing(sim, 'inner-gate')) return;
      observed = true;
      const o = sim.getMatchStatus().objective!;
      expect([o.progress, ...(o.also ?? [])].some(c => /rams lost/i.test(c?.label ?? ''))).toBe(true);
    });
    expect(observed).toBe(true);
  });
});


it('playtest 4 delivers hillfort reinforcements from beyond the edge, then inside the map holding for their first order', () => {
  const original = getScenario('hillfort')!;
  const scenario = { ...original, ruleset: { ...original.ruleset, timers: original.ruleset.timers.map(t => t.id === 'west-ram' ? { ...t, startTicks: 1 } : t) } };
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const { width, height } = scenario.map.bounds;
  const initial = new Set(sim.dots.filter(d => d.side === 'A').map(d => d.id));
  const fresh = new Map<number, { x: number; y: number }>();
  let firstSeenOutside = false;
  for (let t = 0; t < 30 * 60 && (t < 60 || sim.getReserveMarkers().length === 0); t++) {
    sim.step(1 / 60);
    for (const d of sim.dots) {
      if (d.side !== 'A' || d.role === 'civilian' || initial.has(d.id) || fresh.has(d.id)) continue;
      fresh.set(d.id, { ...d.pos });
      if (d.pos.x < 0 || d.pos.y < 0 || d.pos.x > width || d.pos.y > height) firstSeenOutside = true;
    }
  }
  expect(fresh.size).toBeGreaterThan(0);
  expect(firstSeenOutside).toBe(true);
  const dots = sim.dots.filter(d => fresh.has(d.id));
  for (let tick = 0; tick < 3 * 60; tick++) sim.step(1 / 60);
  const positions = dots.map(d => ({ ...d.pos }));
  for (let tick = 0; tick < 20; tick++) sim.step(1 / 60);
  dots.forEach((dot, i) => expect(Math.hypot(dot.pos.x - positions[i]!.x, dot.pos.y - positions[i]!.y)).toBeLessThan(2));
  const marked = sim.getReserveMarkers();
  expect(marked.some(marker => {
    const region = scenario.map.entities.find(e => e.id === marker.regionId);
    return region?.kind === 'region' && dots.every(dot => Math.hypot(dot.pos.x - region.pos.x, dot.pos.y - region.pos.y) < 20);
  })).toBe(true);
  for (const dot of dots) {
    expect(dot.target).toBeNull();
    expect(dot.scripted === true).toBe(false);
    expect(Math.min(dot.pos.x, width - dot.pos.x, dot.pos.y, height - dot.pos.y)).toBeGreaterThanOrEqual(60);
  }
});

describe('hillfort: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('hillfort', { overrun: /last fighter/i, goal: /outer works.*storm the keep/i, nightfall: /before dark/i, ramsLost: /lose all eight.*before.*inner gate/i }));
  it('never talks about controls', () => expectNoControlWords('hillfort'));
});
