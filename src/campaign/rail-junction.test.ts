import { describe, expect, it } from 'vitest';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { trainCars } from '../render/trains';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';

const ID = 'rail-junction';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 8;

function entity(id: string): { pos: Vec2; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Rail Junction map has no entity '${id}'`);
  return found as { pos: Vec2; radius?: number };
}

function ownerOf(sim: Simulation, pointId: string): string | null {
  return sim.capturePoints.find((p) => p.id === pointId)!.owner;
}

/**
 * - `box-and-junction`: a picket clears the junction; everyone else clears the signal box.
 * - `box-only`: the whole force clears the signal box; no one stays on the junction.
 * - `junction`: the whole force clears the junction and never goes forward.
 * The game stops at a result, or when `watch` (which sees the sim after every tick) returns true.
 */
type Plan = 'box-and-junction' | 'box-only' | 'junction';

function play(
  plan: Plan,
  tier: AiTier = 'easy',
  watch?: (sim: Simulation, tick: number) => boolean | void,
): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const rear = sim.dots.filter(d => d.side === 'A' && /^(junction-company|crossing-picket)/.test(d.entityId ?? '')).map(d => d.id);
  const forward = sim.dots.filter(d => d.side === 'A' && !rear.includes(d.id)).map(d => d.id);
  const known = new Set(sim.dots.filter(d => d.side === 'A').map(d => d.id));
  const phases = new Map<string, string>();
  const pending: { due: number; ids: number[]; target: Vec2 }[] = [];
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan !== 'box-and-junction') {
      if (t === 150) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [entity(plan === 'junction' ? 'junction' : 'box').pos] });
    } else {
      const fresh = sim.dots.filter(d => d.side === 'A' && !known.has(d.id));
      if (fresh.length) {
        fresh.forEach(d => known.add(d.id));
        const target = sim.getElapsed() < 50 ? rear : forward;
        target.push(...fresh.map(d => d.id));
        pending.push({ due: t + 150, ids: fresh.map(d => d.id), target: entity(sim.getElapsed() < 50 ? 'junction' : 'box').pos });
      }
      for (const [group, point] of [[rear, 'junction'], [forward, 'box']] as const) {
        const shell = sim.getBombardments().find(s => s.regionId === `${point}-shell`);
        const phase = shell ? String(Math.round((sim.getElapsed() + (shell.warningTicks + shell.remainingTicks) / 60) / 20)) : 'clear';
        if (phases.get(point) !== phase) {
          phases.set(point, phase);
          pending.push({ due: t + 150, ids: [...group], target: entity(shell ? `${point}-flank` : point).pos });
        }
      }
    }
    for (let i = 0; i < pending.length;) {
      const order = pending[i]!;
      if (order.due > t) { i++; continue; }
      pending.splice(i, 1);
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: order.ids }, path: [order.target] });
    }
    driver.runFrame(sim, DT, 1);
    if (watch?.(sim, t) === true) break;
  }
  return sim.getMatchResult();
}

interface Sample {
  /** The signal box's owner. */
  box: string | null;
  /** The objective counter's `done`, or NaN while the line shows none. */
  done: number;
}

interface Recording {
  result: MatchResult | null;
  lines: string[];
  /** One sample per tick. */
  samples: Sample[];
}

/** Play `plan` on easy, recording the objective line and the signal box. */
function record(plan: Plan): Recording {
  const lines: Recording['lines'] = [];
  const samples: Sample[] = [];
  const result = play(plan, 'easy', (sim) => {
    const objective = sim.getMatchStatus().objective;
    if (objective !== undefined && lines[lines.length - 1] !== objective.text) lines.push(objective.text);
    samples.push({
      box: ownerOf(sim, 'box'),
      done: objective?.progress?.done ?? NaN,
    });
  });
  return { result, lines, samples };
}

/** Runs of consecutive samples matching `when`, as [first, last] sample indices. */
function stretches(samples: Sample[], when: (s: Sample) => boolean): [number, number][] {
  const runs: [number, number][] = [];
  samples.forEach((s, i) => {
    if (!when(s)) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[1] === i - 1) last[1] = i;
    else runs.push([i, i]);
  });
  return runs;
}

/**
 * Asserts the line clock stood still through every stretch of at least two seconds matching
 * `stopped` (a tick of slack at its start, where the clock stops the tick after the cause)
 * and never ran backwards — a pause, not a reset.
 */
function expectClockPausedWhile(samples: Sample[], stopped: (s: Sample) => boolean): void {
  const long = stretches(samples, stopped).filter(([from, to]) => to - from >= 120);
  expect(long.length).toBeGreaterThan(0);
  for (const [from, to] of long) {
    const counted = samples.slice(from + 1, to + 1).map((s) => s.done);
    expect(counted.every((d) => !Number.isNaN(d))).toBe(true);
    expect(new Set(counted).size).toBe(1);
  }
  const counted = samples.map((s) => s.done).filter((d) => !Number.isNaN(d));
  expect(counted).toEqual([...counted].sort((a, b) => a - b));
}

const recordings = new Map<Plan, Recording>();

/** One easy game per plan, recorded once and shared by the tests that read it. */
function recorded(plan: Plan): Recording {
  if (!recordings.has(plan)) recordings.set(plan, record(plan));
  return recordings.get(plan)!;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Rail Junction (Coldbeck) mission', { timeout: 120_000 }, () => {
  it('wins on Easy when the last train clears, while the junction is still ours', () => {
    let finishedAt = -1;
    let lastLineDone = -1;
    let clearedAt: number | undefined;
    const result = play('box-and-junction', 'easy', (sim, t) => {
      finishedAt = t;
      lastLineDone = sim.getTimerRun('line');
      if (lastLineDone === getScenario(ID)!.ruleset.timers.find((tm) => tm.id === 'line')!.startTicks) clearedAt ??= t;
      if (sim.getMatchResult() !== null) expect(ownerOf(sim, 'junction')).toBe('A');
    });
    const lineTicks = getScenario(ID)!.ruleset.timers.find((tm) => tm.id === 'line')!.startTicks;

    expect(result).toEqual({ winner: 'A', reason: 'delayed' });
    expect(lastLineDone).toBe(lineTicks);
    expect(finishedAt).toBe(clearedAt);
  });

  it('is lost when the force only sits on the junction and leaves the signal box undefended', () => {
    const { result, samples } = recorded('junction');

    expect(samples.some((s) => s.box === 'B')).toBe(true);
    expect(result?.winner).toBe('B');
  });

  it('is lost when no one stays on the junction: the raid up the high street takes it behind the signal box', () => {
    expect(recorded('box-only').result).toEqual({ winner: 'B', reason: 'lineCut' });
  });

  it('stops the trains while the enemy holds the signal box', () => {
    expectClockPausedWhile(recorded('junction').samples, (s) => s.box === 'B');
  });

  it('counts the trains down on the objective line', () => {
    const { lines } = recorded('box-and-junction');
    const texts = lines.map((l) => l.toLowerCase());

    const trainsToGo = texts.flatMap((t) => {
      const m = /(\d+) trains? to go/.exec(t);
      return m === null ? [] : [Number(m[1])];
    });
    expect(trainsToGo.length).toBeGreaterThan(0);
    expect(trainsToGo).toEqual([...trainsToGo].sort((a, b) => b - a));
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

  it('runs every train on the line clock, the last gone before it runs out', () => {
    const scenario = getScenario(ID)!;
    const trains = (scenario.map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'train' ? [s] : []));
    const lineTicks = scenario.ruleset.timers.find((t) => t.id === 'line')!.startTicks;
    expect(trains.length).toBeGreaterThan(0);
    for (const train of trains) {
      expect(trainCars(train, lineTicks)).toEqual([]);
      expect(train.timerId).toBe('line');
    }
  });
});

it('loses Coldbeck on Medium within 90 seconds when the player gives no orders', () => {
  const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  for (let tick = 0; tick < 180 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
  expect(sim.getMatchResult()?.winner).toBe('B');
  expect(sim.getElapsed()).toBeLessThanOrEqual(90 + 1e-8);
}, 120_000);

it('warns both defensive companies before the last assault’s gunfire', () => {
  let warned: string[] = [];
  play('box-and-junction', 'easy', sim => {
    if (sim.getElapsed() < 75.1) return;
    warned = sim.getBombardments().filter(mark => mark.warningTicks > 0).map(mark => mark.regionId).sort();
    return true;
  });
  expect(warned).toEqual(['box-shell', 'junction-shell']);
}, 120_000);

describe('rail-junction: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('rail-junction', { overrun: /lose every guard/i,
    goal: /five trains.*signal box.*trains stop/i,
    lineCut: /junction for 15 seconds in all.*line is cut/i,
    trainsCaught: /five trains.*before their army arrives/i,
  }));
  it('never talks about controls', () => expectNoControlWords('rail-junction'));
});
