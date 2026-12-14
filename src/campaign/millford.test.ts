import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { applyMoveOrder } from '../input/order';
import { hudViewModel } from '../render/hud';
import { missionFeedback } from '../render/hud-model';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'millford';
const DT = 1 / 60;
const MAX_SECONDS = 210;
/** Where each landmark's fire is set. */
const LANDMARKS = { mill: 'mill-yard', wharf: 'wharf-quay', church: 'church-door' } as const;

function at(id: string): Vec2 {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined || !('pos' in found)) throw new Error(`Millford map has no positioned entity '${id}'`);
  return { ...found.pos };
}
const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);
const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
const ours = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.scripted !== true);
const ownerOf = (sim: Simulation, id: string): string | null => sim.capturePoints.find((p) => p.id === id)!.owner;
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
 * A company that reacts: nine guard the mill on our bank; the rest take the bridgehead, the market and then the east
 * gate as the line opens them, and eight of them go to put out any fire across the river they can see being set.
 * Fresh companies join the main body.
 */
function reactingPlan(): (g: Game, tick: number) => void {
  let mill: Set<number> | null = null;
  let gate = false;
  return (g, tick) => {
    const east = g.sim.capturePoints.find(p => p.id === 'town-east')!;
    gate ||= east.capturableBy === 'all' || east.capturableBy.includes('A');
    if (tick % 30 !== 0) return;
    const { sim } = g;
    mill ??= new Set(ours(sim).slice(0, 9).map((d) => d.id));
    const guard = ours(sim).filter((d) => mill!.has(d.id));
    const main = ours(sim).filter((d) => !mill!.has(d.id));
    const threat = sim.dots.find((d) => d.side === 'B' && d.guard === undefined && dist(d.pos, at('mill-yard')) < 30);
    g.order(guard, [threat?.pos ?? at('mill-yard')]);
    const arsonist = (['wharf', 'church'] as const).flatMap((l) => sim.dots.filter((d) => d.side === 'B' && dist(d.pos, at(LANDMARKS[l])) < 20))[0];
    const detach = arsonist === undefined ? [] : main.slice(0, 8);
    if (arsonist !== undefined) g.order(detach, [arsonist.pos]);
    const body = main.filter((d) => !detach.includes(d));
    const goal = gate ? 'town-east' : ownerOf(sim, 'bridgehead') === 'A' ? 'market' : 'bridgehead';
    const enemy = sim.dots.find((d) => d.side === 'B' && dist(d.pos, at(goal)) < 25);
    g.order(body, [enemy?.pos ?? at(goal)]);
  };
}

describe('Millford mission', { timeout: 480_000 }, () => {
  it('is lost on medium within ninety seconds when nobody moves: the town burns', () => {
    const g = game('medium');
    const result = run(g, () => {});

    expect(result).toEqual({ winner: 'B', reason: 'burned' });
    expect(g.sim.getElapsed()).toBeLessThanOrEqual(90);
  });

  it('is lost on medium by the whole army marching on the bridgehead, the market and the east gate without answering the fires', () => {
    const result = run(game('medium'), (g, tick) => {
      if (tick % 60 !== 0) return;
      const goal = /take the east gate/i.test(line(g.sim)) ? 'town-east' : ownerOf(g.sim, 'bridgehead') === 'A' ? 'market' : 'bridgehead';
      g.order(ours(g.sim), [at(goal)]);
    });

    expect(result).toEqual({ winner: 'B', reason: 'burned' });
  });

  it('is won by a company that guards the mill, answers the fires across the river and takes the town', () => {
    for (const tier of ['easy', 'medium'] as const) {
      expect(run(game(tier), reactingPlan()), tier).toEqual({ winner: 'A', reason: 'townTaken' });
    }
  });

  it('does not let a landmark burn while one of ours stands at it', () => {
    const g = game('medium');
    let millFired = false;
    run(g, (game, tick) => {
      if (tick === 0) game.order(ours(game.sim), [at('mill-yard')]);
    }, 45, (sim) => { millFired ||= /the mill burned down/i.test(line(sim)); });

    expect(millFired).toBe(false);
  });

  it('opens the market with the bridgehead, and the east gate once the market has held', () => {
    const g = game('easy');
    const seen: string[] = [];
    run(g, reactingPlan(), MAX_SECONDS, (sim) => {
      const text = line(sim);
      if (/The wharf is ours.*Take the market square|You held the market.*Take the east gate/i.test(text) && !seen.includes(text)) seen.push(text);
    });

    expect(seen).toEqual([expect.stringMatching(/take the market square/i), expect.stringMatching(/take the east gate/i)]);
  });

  it('aims the archers at the crossing that holds the most of ours, after a warning', () => {
    const g = game('easy');
    const aimed: { regionId: string; warning: boolean }[] = [];
    run(g, (game, tick) => { if (tick === 0) game.order(ours(game.sim), [at('south-crossing')]); }, 10, (sim) => {
      for (const b of sim.getBombardments()) if (!aimed.some((a) => a.regionId === b.regionId)) aimed.push({ regionId: b.regionId, warning: b.warningTicks > 0 });
    });

    expect(aimed).toEqual([{ regionId: 'south-crossing', warning: true }]);
  });

  it('shows the landmarks it can lose on the line from the start', () => {
    const g = game('medium');
    run(g, () => {}, 1);

    expect(counters(g.sim)).toEqual([expect.objectContaining({ label: 'burned', done: 0, target: 2 })]);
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
      const banner = hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: { winner: reason === 'townTaken' ? 'A' : 'B', reason }, disconnected: false, overtime: false, outcomes }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});

/** Advance real fixed ticks without the opposing player's tactical driver. */
function stepFor(sim: Simulation, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * 60); i++) sim.step(DT);
}

function fireFixture(): Simulation {
  const scenario = getScenario(ID)!;
  const def = scenarioMatchDefinition(scenario, 3, 'medium');
  // Only authored, public mission logic runs; remove timed enemy waves for precise fire timing.
  def.ruleset!.triggers = def.ruleset!.triggers.map(t => ({ ...t, effects: t.effects.filter(e => e.kind !== 'spawnUnits' || e.side !== 'B') }));
  const { sim } = createMatchSimulation(def);
  return sim;
}

describe('Millford readable fires and arrivals', () => {
  it('draws every burning footprint beside its landmark label, with no initial fire', () => {
    const scenario = getScenario(ID)!;
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
    for (const [name, id] of Object.entries(LANDMARKS)) {
      const region = sim.regions.find(r => r.id === id)!;
      expect(region.marked, name).toBe(true);
      const label = scenario.map.presentation!.scenery!.find(s => s.kind === 'label' && new RegExp(name === 'mill' ? 'watermill' : name, 'i').test(s.text));
      expect(label, name).toBeDefined();
      if (label?.kind !== 'label') throw new Error(`Missing ${name} label`);
      expect(dist(region.pos, label.pos), name).toBeLessThanOrEqual(18);
    }
    stepFor(sim, 7);
    for (const name of Object.keys(LANDMARKS)) expect(sim.getTimerRun(`${name}-fire`)).toBeLessThanOrEqual(1);
  });

  it('keeps a running burn countdown when a fresh company arrives', () => {
    const sim = fireFixture();
    stepFor(sim, 19);
    const enemy = sim.dots.find(d => d.side === 'B')!;
    enemy.pos = at('mill-yard');
    enemy.guard = { post: at('mill-yard'), radius: 0 };
    stepFor(sim, 2);
    expect(counters(sim)).toContainEqual(expect.objectContaining({ label: 'burns', done: expect.any(Number), target: 8 }));
    expect(line(sim)).toMatch(/arsonists are setting fire to the mill/i);
  });

  it('announces a new arsonist party even while another landmark is burning', () => {
    const sim = fireFixture();
    stepFor(sim, 27);
    const enemy = sim.dots.find(d => d.side === 'B')!;
    enemy.pos = at('mill-yard');
    enemy.guard = { post: at('mill-yard'), radius: 0 };
    stepFor(sim, 1.1);
    const notices = (sim as Simulation & { getNotices(): readonly { text: string }[] }).getNotices();
    expect(notices.some(n => /arsonists.*wharf/i.test(n.text))).toBe(true);
    expect(line(sim)).toMatch(/arsonists are setting fire to the mill/i);
  });

  it('keeps burn progress between visits and exposes it at the landmark', () => {
    const sim = fireFixture();
    stepFor(sim, 1);
    const enemy = sim.dots.find(d => d.side === 'B')!;
    enemy.pos = at('mill-yard');
    enemy.guard = { post: at('mill-yard'), radius: 0 };
    stepFor(sim, 2);
    const elapsed = sim.getTimerRun('mill-fire');
    enemy.pos = {x: 440, y: 240};
    enemy.guard = { post: { ...enemy.pos }, radius: 0 };
    stepFor(sim, 2);
    expect(sim.getTimerRun('mill-fire')).toBeLessThanOrEqual(elapsed + 1);
    const bars = (sim as Simulation & { getRegionTimerBars(): readonly { label: string; elapsedSeconds: number }[] }).getRegionTimerBars();
    expect(bars.find(b => /mill/i.test(b.label))?.elapsedSeconds).toBeGreaterThanOrEqual(1.9);
    enemy.pos = at('mill-yard');
    enemy.guard = { post: at('mill-yard'), radius: 0 };
    stepFor(sim, 1);
    expect(sim.getTimerRun('mill-fire')).toBeGreaterThan(elapsed + 50);
  });

  it('holds a fresh company at its arrival until it is ordered', () => {
    const sim = fireFixture();
    const original = new Set(sim.dots.map(d => d.id));
    stepFor(sim, 20.1);
    const fresh = sim.dots.filter(d => d.side === 'A' && !original.has(d.id));
    expect(fresh).toHaveLength(11);
    const positions = fresh.map(d => ({...d.pos}));
    stepFor(sim, 3);
    fresh.forEach((d, i) => expect(dist(d.pos, positions[i]!)).toBeLessThan(1));
    applyMoveOrder(sim.dots, {owner:'A', selection:{kind:'ids',ids:fresh.map(d=>d.id)}, path:[at('mill-yard')]}, sim.navGrid);
    stepFor(sim, 1);
    expect(fresh.some((d,i)=>dist(d.pos,positions[i]!)>2)).toBe(true);
  });
});

describe('millford burn bars', () => {
  it('names each landmark once in its burn bar', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('millford')!, 1, 'medium'));
    sim.step(1 / 60);
    const texts = missionFeedback(sim).bars.map(b => b.text);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toMatch(/\bburn burn\b/);
    expect(texts).toContain('mill · fire 0/8s');
  });
});

describe('millford: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('millford', { overrun: /last man/i, goal: /wharf.*market.*30 seconds.*east gate/i, burned: /mill.*wharf.*church.*two burn/i, dugIn: /before they dig in/i }));
  it('never talks about controls', () => expectNoControlWords('millford'));
});
