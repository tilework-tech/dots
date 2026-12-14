import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'outpost-retake';
const DT = 1 / 60;
const MAX_SECONDS = 200;
const CROSSINGS = ['watch-knoll', 'bridge', 'shallows'] as const;
const ROADS = ['north-road', 'east-road', 'south-road'] as const;

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined || !('pos' in found)) throw new Error(`Outpost retake map has no positioned entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}
const at = (id: string): Vec2 => ({ ...entity(id).pos });
const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);
function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  return r.radius !== undefined ? dist(p, r.pos) <= r.radius : Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}
const ours = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.scripted !== true);
const theirs = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'B' && d.role !== 'civilian');
const outpostOurs = (sim: Simulation): boolean => sim.capturePoints.find((p) => p.id === 'outpost')!.owner === 'A';
function counters(sim: Simulation): { label?: string; done: number; target?: number }[] {
  const o = sim.getMatchStatus().objective;
  return [o?.progress, ...(o?.also ?? [])].filter((c): c is NonNullable<typeof c> => c !== null && c !== undefined);
}

interface Game { sim: Simulation; order(dots: readonly Dot[], path: Vec2[]): void; step(): void }

function game(tier: AiTier): Game {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }));
  return {
    sim,
    order: (dots, path) => { if (dots.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path }); },
    step: () => driver.runFrame(sim, DT, 1),
  };
}

function run(g: Game, plan: (g: Game, tick: number) => void, seconds = MAX_SECONDS, watch?: (sim: Simulation) => void): MatchResult | null {
  for (let t = 0; t < seconds * 60 && g.sim.getMatchResult() === null; t++) {
    plan(g, t);
    g.step();
    watch?.(g.sim);
  }
  return g.sim.getMatchResult();
}

/**
 * The force takes the outpost; then a garrison of sixteen stays on it while everyone else
 * breaks up whatever is massing at the nearest crossing that holds any, newcomers joining them.
 */
function reactingPlan(): (g: Game, tick: number) => void {
  let garrison: Set<number> | null = null;
  return (g, tick) => {
    if (tick % 30 !== 0) return;
    const { sim } = g;
    if (garrison === null) {
      g.order(ours(sim), [at('west-gate'), at('outpost')]);
      if (outpostOurs(sim)) garrison = new Set(ours(sim).sort((a, b) => dist(a.pos, at('outpost')) - dist(b.pos, at('outpost'))).slice(0, 16).map((d) => d.id));
      return;
    }
    const hold = ours(sim).filter((d) => garrison!.has(d.id));
    const mobile = ours(sim).filter((d) => !garrison!.has(d.id));
    const threat = theirs(sim).filter((e) => dist(e.pos, at('outpost')) < 30)[0];
    g.order(hold, [threat?.pos ?? at('outpost')]);
    const masses = CROSSINGS.map((c) => ({ c, n: theirs(sim).filter((e) => dist(e.pos, at(c)) < 16).length })).filter((m) => m.n > 0);
    const centre = mobile.length === 0 ? at('outpost') : { x: mobile.reduce((s, d) => s + d.pos.x, 0) / mobile.length, y: mobile.reduce((s, d) => s + d.pos.y, 0) / mobile.length };
    const target = masses.sort((a, b) => dist(at(a.c), centre) - dist(at(b.c), centre))[0];
    g.order(mobile, [target === undefined ? at('outpost') : at(target.c)]);
  };
}

/** The whole force takes the outpost and stands on it. */
function blobPlan(): (g: Game, tick: number) => void {
  return (g, tick) => { if (tick % 60 === 0) g.order(ours(g.sim), [at('west-gate'), at('outpost')]); };
}

describe('Outpost retake mission', { timeout: 480_000 }, () => {
  it('is lost on medium within ninety seconds when nobody moves: they dig in at the outpost', () => {
    const g = game('medium');
    const result = run(g, () => {});

    expect(result).toMatchObject({ winner: 'B', reason: 'dugIn' });
    expect(g.sim.getElapsed()).toBeLessThanOrEqual(90);
  });

  it('is lost on medium by the whole force standing on the outpost while the crossings mass and come on', () => {
    expect(run(game('medium'), blobPlan())?.winner).toBe('B');
  });

  it('is won on medium by a garrison on the outpost and a company that breaks up each mass as it gathers', () => {
    expect(run(game('medium'), reactingPlan())).toMatchObject({ winner: 'A', reason: 'lineRestored' });
  });

  it('shows from the start the clock by which the outpost must be ours, and stops it once it is', () => {
    const g = game('medium');
    let atStart: { done: number; target?: number } | undefined;
    let stopped = -1;
    run(g, reactingPlan(), 90, (sim) => {
      atStart ??= counters(sim).find((c) => c.label === 'they dig in');
      if (stopped < 0 && outpostOurs(sim)) stopped = sim.getTimerRun('retake');
    });

    expect(atStart?.target).toBe(75);
    expect(stopped).toBeGreaterThan(0);
    expect(g.sim.getTimerRun('retake')).toBe(stopped);
  });

  it('masses a company at two crossings at once, and nothing on the far roads before the outpost is ours', () => {
    const g = game('easy');
    const known = new Set(theirs(g.sim).map((d) => d.id));
    const spawns: { t: number; roads: string[] }[] = [];
    let taken = Infinity;
    run(g, reactingPlan(), 90, (sim) => {
      if (taken === Infinity && outpostOurs(sim)) taken = sim.getElapsed();
      const fresh = theirs(sim).filter((d) => !known.has(d.id));
      for (const d of fresh) known.add(d.id);
      if (fresh.length > 0) spawns.push({ t: sim.getElapsed(), roads: [...new Set(fresh.map((d) => ROADS.reduce((best, r) => (dist(d.pos, at(r)) < dist(d.pos, at(best)) ? r : best))))] });
    });

    expect(spawns.length).toBeGreaterThan(0);
    expect(spawns.every((s) => s.t >= taken)).toBe(true);
    expect(spawns[0]!.roads.length).toBe(2);
  });

  it('runs the hold only while the outpost is ours, and wins when it is done', () => {
    const g = game('medium');
    let ran = 0;
    let ranWhileTheirs = 0;
    let ranWhileEmpty = 0;
    let wasOurs = false;
    let wasManned = false;
    const result = run(g, reactingPlan(), MAX_SECONDS, (sim) => {
      const now = sim.getTimerRun('hold');
      if (!wasOurs && now > ran) ranWhileTheirs += now - ran;
      if (!wasManned && now > ran) ranWhileEmpty += now - ran;
      ran = now;
      wasOurs = outpostOurs(sim);
      wasManned = ours(sim).some((d) => inRegion(d.pos, 'outpost-ring'));
    });

    expect(result?.reason).toBe('lineRestored');
    expect(ran).toBe(60 * 60);
    expect(ranWhileTheirs).toBeLessThanOrEqual(1);
    expect(ranWhileEmpty).toBeLessThanOrEqual(1);
  });

  it('stops the hold while the outpost is ours but no one of ours stands on it, and says so once', () => {
    const g = game('medium');
    g.step();
    g.sim.capturePoints.find((p) => p.id === 'outpost')!.owner = 'A';
    for (const d of theirs(g.sim)) d.hp = -1000;
    for (let t = 0; t < 3 * 60; t++) g.step();
    expect(g.sim.getTimerRun('hold')).toBeLessThanOrEqual(1);
    const calls = g.sim.getDialogue().flatMap((entry) => entry.lines.map((line) => line.text));
    expect(calls.filter(text => /no one.*hold counts only while/i.test(text))).toHaveLength(1);
    const one = ours(g.sim)[0]!;
    one.pos = at('outpost');
    g.order([one], [at('outpost')]);
    for (let t = 0; t < 3 * 60; t++) g.step();
    expect(g.sim.getTimerRun('hold')).toBeGreaterThan(60);
  });

  it('counts each gathering where it masses, on the line from its first call', () => {
    const g = game('medium');
    let shown: string[] = [];
    run(g, reactingPlan(), MAX_SECONDS, (sim) => {
      if (shown.length === 0 && /massing/.test(sim.getMatchStatus().objective?.text ?? '')) shown = counters(sim).map((c) => c.label ?? '');
    });
    expect(shown).toEqual(['held', 'massing', 'massing']);
  });

  it('calls a gathering broken when pickets scatter it before it grows, and it no longer comes on', () => {
    const { ruleset } = getScenario(ID)!;
    const broken = ruleset.triggers.filter((t) => t.id.startsWith('a-broken-'));
    expect(broken.length).toBe(8);
    for (const t of broken) {
      expect(t.enabled).toBe(false);
      expect(t.effects).toContainEqual({ kind: 'deactivateTrigger', triggerId: t.id.replace('a-broken-', 'a-on-') });
    }
  });

  it('brings a company of ours up from the west every twenty-five seconds, under the player\'s orders', () => {
    const g = game('easy');
    const start = new Set(g.sim.dots.filter((d) => d.side === 'A').map((d) => d.id));
    run(g, () => {}, 52);
    const fresh = g.sim.dots.filter((d) => d.side === 'A' && !start.has(d.id));

    expect(fresh.length).toBe(12);
    expect(fresh.every((d) => d.scripted !== true)).toBe(true);
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    const g = game('medium');
    const observer = new PaceObserver(g.sim, { world: getScenario(ID)!.map.bounds });
    run(g, reactingPlan(), MAX_SECONDS, () => observer.sample());
    const metrics = observer.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const outcomes = ruleset.hud?.outcomes ?? {};
    const endings = ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'declareVictory' || e.kind === 'declareDefeat' ? [e.reason ?? t.id] : [])));

    expect(endings.length).toBeGreaterThan(0);
    for (const reason of endings) {
      const banner = hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: { winner: reason === 'lineRestored' ? 'A' : 'B', reason }, disconnected: false, overtime: false, outcomes }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});


it('playtest 4 announces a lost outpost only after it has been retaken', () => {
  const g = game('medium');
  const notices = () => g.sim.getNotices();
  g.step();
  expect(notices().some(n => /lost.*outpost/i.test(n.text))).toBe(false);
  const point = g.sim.capturePoints.find(p => p.id === 'outpost')!;
  point.owner = 'A';
  g.step();
  point.owner = 'B';
  g.step();
  expect(notices().some(n => /lost.*outpost.*resume the timer/i.test(n.text))).toBe(true);
});


it('playtest 4 delivers outpost-retake reinforcements inside the map holding for their first order', () => {
  const scenario = getScenario('outpost-retake')!;
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const initial = new Set(sim.dots.map(d => d.id));
  const freshDots = () => sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian' && !initial.has(d.id));
  let marked = false;
  for (let t = 0; t < 32 * 60 + 1; t++) {
    sim.step(1 / 60);
    marked ||= sim.getReserveMarkers().some(marker => {
      const region = scenario.map.entities.find(e => e.id === marker.regionId);
      const fresh = freshDots();
      return region?.kind === 'region' && fresh.length > 0 && fresh.every(dot => Math.hypot(dot.pos.x - region.pos.x, dot.pos.y - region.pos.y) < 20);
    });
  }
  const fresh = freshDots();
  expect(fresh.length).toBeGreaterThan(0);
  expect(marked).toBe(true);
  const positions = fresh.map(d => ({ ...d.pos }));
  for (let tick = 0; tick < 20; tick++) sim.step(1 / 60);
  fresh.forEach((dot, i) => expect(Math.hypot(dot.pos.x - positions[i]!.x, dot.pos.y - positions[i]!.y)).toBeLessThan(4));
  for (const dot of fresh) {
    expect(dot.target).toBeNull();
    expect(dot.scripted === true).toBe(false);
    expect(Math.min(dot.pos.x, scenario.map.bounds.width - dot.pos.x, dot.pos.y, scenario.map.bounds.height - dot.pos.y)).toBeGreaterThanOrEqual(60);
  }
});

describe('outpost-retake: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('outpost-retake', { overrun: /one defender alive/i, goal: /retake the outpost[\s\S]*hold it/i, dugIn: /75 seconds.*hold it.*inside.*minute.*after dark.*lose.*empty.*theirs/i }));
  it('never talks about controls', () => expectNoControlWords('outpost-retake'));
});
