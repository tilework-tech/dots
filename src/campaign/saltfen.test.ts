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

const ID = 'saltfen';
const DT = 1 / 60;
const MAX_SECONDS = 240;
const GUNS = ['gun-north', 'gun-mid', 'gun-south'] as const;
type Gun = (typeof GUNS)[number];
/** The way each company crosses to its gun. */
const WAYS: Record<Gun, string[]> = {
  'gun-north': ['north-causeway', 'hamlet', 'hamlet-causeway', 'gun-north'],
  'gun-mid': ['dyke', 'main-causeway', 'gun-mid'],
  'gun-south': ['reeds', 'gun-south'],
};

function at(id: string): Vec2 {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined || !('pos' in found)) throw new Error(`Saltfen map has no positioned entity '${id}'`);
  return { ...found.pos };
}
const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);
const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
const ours = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.scripted !== true);
const theirs = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'B' && d.role !== 'civilian');
const ownerOf = (sim: Simulation, id: string): string | null => sim.capturePoints.find((p) => p.id === id)!.owner;
function counters(sim: Simulation): { label?: string; done: number; target?: number }[] {
  const o = sim.getMatchStatus().objective;
  return [o?.progress, ...(o?.also ?? [])].filter((c): c is NonNullable<typeof c> => c !== null && c !== undefined);
}
const wallHits = (sim: Simulation): { done: number; target?: number } | undefined => counters(sim).find((c) => c.label === 'wall hits');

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

/** Orders a group once, when it is told something new. */
function orders(): (g: Game, key: string, dots: readonly Dot[], path: Vec2[]) => void {
  const last = new Map<string, string>();
  return (g, key, dots, path) => {
    const sig = `${dots.length}:${path.map((p) => `${Math.round(p.x / 8)},${Math.round(p.y / 8)}`).join(';')}`;
    if (last.get(key) === sig) return;
    last.set(key, sig);
    g.order(dots, path);
  };
}

/**
 * Three companies, one over each way onto its own gun; each fights whatever comes at its gun.
 * The second company goes to whichever gun is theirs, or else the one with the fewest of ours; a gun
 * lost again draws the biggest other company onto it too.
 */
function splitPlan(): (g: Game, tick: number) => void {
  let company: Map<number, Gun> | null = null;
  const send = orders();
  return (g, tick) => {
    if (tick % 30 !== 0) return;
    const { sim } = g;
    if (company === null) {
      const start = ours(sim).sort((a, b) => a.pos.y - b.pos.y);
      const third = Math.ceil(start.length / 3);
      company = new Map(start.map((d, i) => [d.id, GUNS[Math.min(2, Math.floor(i / third))]!]));
    }
    for (const d of ours(sim)) {
      if (company.has(d.id)) continue;
      const lost = GUNS.find((gun) => ownerOf(sim, gun) !== 'A');
      const weakest = [...GUNS].sort((a, b) => ours(sim).filter((o) => company!.get(o.id) === a).length - ours(sim).filter((o) => company!.get(o.id) === b).length)[0]!;
      company.set(d.id, lost ?? weakest);
    }
    // A gun theirs again, while others are ours, draws the biggest other company onto it too.
    const size = (gun: Gun): number => ours(sim).filter((d) => company!.get(d.id) === gun).length;
    const lostGun = GUNS.find((gun) => ownerOf(sim, gun) !== 'A' && GUNS.some((o) => ownerOf(sim, o) === 'A'));
    const helper = lostGun === undefined ? undefined : GUNS.filter((gun) => gun !== lostGun).sort((a, b) => size(b) - size(a))[0];
    for (const gun of GUNS) {
      if (gun === helper) continue;
      const dots = ours(sim).filter((d) => company!.get(d.id) === gun || (gun === lostGun && company!.get(d.id) === helper));
      if (dots.length === 0) continue;
      const threat = theirs(sim).filter((e) => dist(e.pos, at(gun)) < 30).sort((a, b) => dist(a.pos, at(gun)) - dist(b.pos, at(gun)))[0];
      const there = dots.filter((d) => dist(d.pos, at(gun)) < 30).length >= dots.length / 2;
      send(g, gun, dots, threat !== undefined && there ? [threat.pos] : there ? [at(gun)] : WAYS[gun].map(at));
    }
  };
}

/** The whole force over the main causeway onto the middle gun, then parked on it. */
function blobPlan(): (g: Game, tick: number) => void {
  const send = orders();
  return (g, tick) => { if (tick % 30 === 0) send(g, 'all', ours(g.sim), WAYS['gun-mid'].map(at)); };
}

describe('Saltfen mission', { timeout: 480_000 }, () => {
  it('is lost on medium within ninety seconds when nobody moves: the guns bring the wall down', () => {
    const g = game('medium');
    const result = run(g, () => {});

    expect(result).toMatchObject({ winner: 'B', reason: 'shelled' });
    expect(g.sim.getElapsed()).toBeLessThanOrEqual(90);
  });

  it('is lost on medium by the whole force taking the middle gun and parking on it', () => {
    const result = run(game('medium'), blobPlan());

    expect(result?.winner).toBe('B');
  });

  it('is won on medium by three companies, one on each gun, that fight what comes at their gun', () => {
    const result = run(game('medium'), splitPlan());

    expect(result).toMatchObject({ winner: 'A', reason: 'gunsSilenced' });
  });

  it('shows the wall hits that lose it on the line from the start', () => {
    const g = game('medium');
    run(g, () => {}, 1);

    expect(wallHits(g.sim)).toMatchObject({ done: 0, target: 18 });
  });

  it('counts one hit on the wall for every volley from a gun still theirs, and none from a gun of ours', () => {
    const idle = game('medium');
    run(idle, () => {}, 7);
    expect(wallHits(idle.sim)?.done).toBe(3);

    // Volleys fall every fifteen seconds from five; compare each volley's hits with the guns still theirs as it fell.
    const g = game('medium');
    const volleys: { theirs: number; hits: number }[] = [];
    let hits = 0;
    let gunsTheirs = 3;
    let ticks = 0;
    run(g, splitPlan(), MAX_SECONDS, (sim) => {
      ticks++;
      if (ticks > 5 * 60 && (ticks - 5 * 60) % (15 * 60) === 30) {
        const now = wallHits(sim)?.done ?? 0;
        volleys.push({ theirs: gunsTheirs, hits: now - hits });
        hits = now;
      }
      if ((ticks - 5 * 60) % (15 * 60) === 0) gunsTheirs = GUNS.filter((gun) => ownerOf(sim, gun) !== 'A').length;
    });

    expect(volleys.some((v) => v.theirs < 3)).toBe(true);
    for (const v of volleys) expect(v.hits).toBe(v.theirs);
  });

  it('sends a column for each gun the first time it falls, and no other column before any gun falls', () => {
    const g = game('medium');
    const spawned: { at: number; count: number }[] = [];
    let known = new Set(theirs(g.sim).map((d) => d.id));
    let firstTaken = Infinity;
    run(g, splitPlan(), 150, (sim) => {
      if (firstTaken === Infinity && GUNS.some((gun) => ownerOf(sim, gun) === 'A')) firstTaken = sim.getElapsed();
      const fresh = theirs(sim).filter((d) => !known.has(d.id));
      if (fresh.length > 0) spawned.push({ at: sim.getElapsed(), count: fresh.length });
      known = new Set([...known, ...fresh.map((d) => d.id)]);
    });

    expect(firstTaken).toBeLessThan(150);
    expect(spawned.every((s) => s.at >= firstTaken)).toBe(true);
    expect(spawned.filter((s) => s.count === 5).length).toBeLessThanOrEqual(3);
  });

  it('runs the hold clock only while all three guns are ours', () => {
    const g = game('medium');
    let ran = 0;
    let allHeld = false;
    let ranWhileAnyTheirs = 0;
    run(g, splitPlan(), MAX_SECONDS, (sim) => {
      const now = sim.getTimerRun('hold');
      if (!allHeld && now > ran) ranWhileAnyTheirs += now - ran;
      ran = now;
      allHeld = GUNS.every((gun) => ownerOf(sim, gun) === 'A');
    });

    expect(ran).toBeGreaterThan(0);
    expect(ranWhileAnyTheirs).toBeLessThanOrEqual(1);
  });

  it('walks the objective line from taking the guns to holding them', () => {
    const g = game('medium');
    const lines = new Set<string>();
    run(g, splitPlan(), MAX_SECONDS, (sim) => lines.add(line(sim)));

    expect([...lines].some((l) => /^Silence the guns/.test(l))).toBe(true);
    expect([...lines].some((l) => /^Hold the guns/.test(l))).toBe(true);
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    const g = game('medium');
    const observer = new PaceObserver(g.sim, { world: getScenario(ID)!.map.bounds });
    run(g, splitPlan(), MAX_SECONDS, () => observer.sample());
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
      const banner = hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: { winner: reason === 'gunsSilenced' ? 'A' : 'B', reason }, disconnected: false, overtime: false, outcomes }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});

describe('saltfen dialogue', () => {
  it('opens with a pausing spoken order from the cast that rings the first place to go', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('saltfen')!, 1, 'medium'));
    sim.step(1 / 60);
    const [opening] = sim.getDialogue();
    expect(opening).toMatchObject({ order: true, pause: true, target: { pointId: 'gun-mid' } });
    expect(opening!.lines[0]!.speaker).toBe('maren');
  });
});

describe('saltfen: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('saltfen', { overrun: /lose the whole company/i, goal: /hold all three guns.*30 seconds/i, shelled: /18 hits.*wall falls/i }));
  it('never talks about controls', () => expectNoControlWords('saltfen'));
});
