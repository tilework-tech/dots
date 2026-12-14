import { describe, expect, it } from 'vitest';
import { createDot, Simulation, vec, type Ruleset } from '../core';
import { evaluateCohort, PaceObserver, type CohortRun } from './pace.testkit';

const DT = 1 / 60;
const WORLD = { width: 400, height: 200 };
const EMPTY_RULESET: Ruleset = { timers: [], triggers: [] };
function advance(sim: Simulation, observer: PaceObserver, seconds: number): void {
  for (let tick = 0; tick < Math.round(seconds * 60); tick++) {
    sim.step(DT);
    observer.sample();
  }
}
function pair(distance = 2, civilian = false): Simulation {
  const sim = new Simulation({ reinforcementPool: 0, maxSpeed: 0, regenPerSecond: 0, ruleset: EMPTY_RULESET });
  sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 30), maxHp: 1000, ...(civilian ? { role: 'civilian' } : {}) }));
  sim.addDot(createDot({ id: 2, side: 'B', pos: vec(30 + distance, 30), maxHp: 1000 }));
  return sim;
}

describe('campaign pace observation', () => {
  it('does not mistake fresh spawns or nearby regen blocking for combat', () => {
    const sim = pair(2.5);
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 1);
    expect(sim.dots[0]!.timeSinceCombat).toBe(0);
    expect(observer.finish().firstContactSeconds).toBeNull();
    expect(observer.finish().combatFraction).toBe(0);
    expect(observer.finish().thresholds.A6).toBe(false);
  });

  it.each([false, true])('measures real damage contact including a civilian: %s', (civilian) => {
    const sim = pair(2, civilian);
    const initialHp = sim.dots[0]!.hp;
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 1);
    expect(sim.dots[0]!.hp).toBeLessThan(initialHp);
    expect(observer.finish().firstContactSeconds).toBeCloseTo(DT);
    expect(observer.finish().combatFraction).toBeCloseTo(1);
  });

  it('uses current fog rather than explored terrain to find the first visible fighter', () => {
    const sim = pair(100);
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 1);
    expect(observer.finish().firstVisibleEnemySeconds).toBeNull();
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(40, 30) }));
    advance(sim, observer, 0.5);
    expect(observer.finish().firstVisibleEnemySeconds).toBeGreaterThanOrEqual(1);
    expect(observer.finish().firstVisibleEnemySeconds).toBeLessThanOrEqual(1.5 + DT);
  });

  it('counts a lethal civilian contact even when the victim vanishes on that tick', () => {
    const sim = pair(2, true);
    sim.dots[0]!.hp = 0.001;
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, DT);
    expect(sim.dots.some((d) => d.id === 1)).toBe(false);
    expect(observer.finish().firstContactSeconds).toBeCloseTo(DT);
  });

  it('counts hunting contact when the animal dies on the first hit', () => {
    const sim = new Simulation({ maxSpeed: 0, reinforcementPool: 0, ruleset: EMPTY_RULESET });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 30) }));
    sim.addDot(createDot({ id: 2, side: 'wild', pos: vec(32, 30), role: 'civilian', wild: true, hp: 0.001 }));
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, DT);
    expect(sim.dots.some((d) => d.id === 2)).toBe(false);
    expect(observer.finish().firstContactSeconds).toBeCloseTo(DT);
    expect(observer.finish().firstVisibleEnemySeconds).toBeNull();
  });

  it('counts counter threshold crossings once, preserving the unprompted ending gap', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'hold', kind: 'clock', startTicks: 600 }],
      triggers: [{ id: 'opening', when: 'everyTick', conditions: [], once: true, enabled: true,
        effects: [{ kind: 'startTimer', timerId: 'hold' }, { kind: 'setObjective', text: 'Hold', counter: { kind: 'timer', timerId: 'hold' } }] }],
    };
    const sim = new Simulation({ reinforcementPool: 0, maxSpeed: 0, ruleset });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(30, 30), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(32, 30), maxHp: 1000 }));
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 12);
    const metrics = observer.finish();
    expect(metrics.prompts.filter((p) => p.kind === 'counter').map((p) => p.detail)).toEqual(['0:50%', '0:80%']);
    expect(metrics.maxPromptGapSeconds).toBeCloseTo(5, 1);
  });

  it('does not let a hidden spawn shorten the visible decision gap', () => {
    const sim = pair();
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 12);
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(300, 160) }));
    advance(sim, observer, 12);
    const metrics = observer.finish();
    expect(metrics.maxPromptGapSeconds).toBeCloseTo(12, 1);
    expect(metrics.maxVisiblePromptGapSeconds).toBeCloseTo(24 - DT, 1);
    expect(metrics.thresholds.A7).toBe(true);
    expect(metrics.visiblePromptThreshold).toBe(false);
  });

  it('counts a new enemy ram as a prompt without calling it a visible fighter', () => {
    const sim = pair();
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 12);
    sim.addDot(createDot({ id: 3, side: 'B', role: 'civilian', pos: vec(300, 160) }));
    advance(sim, observer, 12);
    expect(observer.finish().maxPromptGapSeconds).toBeCloseTo(12, 1);
  });

  it('requires two separated enemy groups threatening player assets', () => {
    const sim = new Simulation({ reinforcementPool: 0, maxSpeed: 0, ruleset: EMPTY_RULESET, capturePoints: [
      { id: 'west', pos: vec(40, 50), owner: 'A', capturableBy: [] },
      { id: 'east', pos: vec(240, 50), owner: 'A', capturableBy: [] },
    ] });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 150) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(70, 50) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(210, 50) }));
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 2);
    expect(observer.finish().splitThreatFraction).toBe(1);
    expect(observer.finish().thresholds.A8).toBe(true);
  });

  it('does not count scattered enemies far from every asset as simultaneous threats', () => {
    const sim = new Simulation({ reinforcementPool: 0, maxSpeed: 0, ruleset: EMPTY_RULESET });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(40, 150) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(70, 50) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(210, 50) }));
    const observer = new PaceObserver(sim, { world: WORLD });
    advance(sim, observer, 2);
    expect(observer.finish().splitThreatFraction).toBe(0);
  });

  it('leaves simulation outcomes and state unchanged', () => {
    const observed = pair(), control = pair();
    const observer = new PaceObserver(observed, { world: WORLD });
    advance(observed, observer, 2);
    for (let i = 0; i < 120; i++) control.step(DT);
    expect(observed.dots).toEqual(control.dots);
    expect(observed.getMatchStatus()).toEqual(control.getMatchStatus());
  });
});

function cohort(mode: CohortRun['mode'], wins: number, seconds = 150, stallStartSeconds?: number): CohortRun[] {
  return Array.from({ length: 10 }, (_, player) => ({ player, mode, seconds,
    winner: player < wins ? 'A' : 'B', ...(stallStartSeconds === undefined ? {} : { stallStartSeconds }) }));
}

describe('campaign pace cohort acceptance', () => {
  it('uses exact ten-player counts and inclusive timing boundaries', () => {
    const result = evaluateCohort([
      ...cohort('idle-start', 0, 90), ...cohort('blob-central', 0), ...cohort('choke-park', 2),
      ...cohort('stalled', 3, 180, 30), ...cohort('stalled', 2, 180, 70), ...cohort('intended', 6),
    ], 'medium', 'castle');
    expect(result.thresholds).toEqual({ A1: true, A2: true, A3: true, A4: true, A10: true, A11: true });
    expect(result.stalledWindowStarts).toEqual([30, 70]);
    expect(result.stalledCoverage).toBe('sampled-windows');
  });

  it('never treats missing, duplicate, or censored runs as acceptance evidence', () => {
    expect(evaluateCohort(cohort('idle-start', 0).slice(0, 9), 'medium', 'castle').thresholds.A1).toBeNull();
    const duplicates = cohort('idle-start', 0, 50).map((r) => ({ ...r, player: 0 }));
    expect(evaluateCohort(duplicates, 'medium', 'castle').thresholds.A1).toBeNull();
    const censored = cohort('idle-start', 0, 50).map((r) => ({ ...r, winner: null }));
    expect(evaluateCohort(censored, 'medium', 'castle').thresholds.A1).toBe(false);
  });

  it('requires the fair win-rate range for the selected tier', () => {
    expect(evaluateCohort(cohort('intended', 10), 'medium', 'castle').thresholds.A11).toBe(false);
    expect(evaluateCohort(cohort('intended', 8), 'easy', 'castle').thresholds.A11).toBe(true);
    expect(evaluateCohort(cohort('intended', 3), 'hard', 'castle').thresholds.A11).toBe(true);
    expect(evaluateCohort(cohort('idle-start', 0, 120), 'medium', 'pass').thresholds.A1).toBe(true);
  });

  it('does not claim a stalled window was tested after every player had already lost', () => {
    expect(evaluateCohort(cohort('stalled', 0, 50, 70), 'medium', 'castle').thresholds.A4).toBeNull();
    expect(evaluateCohort(cohort('intended', 0), 'medium', 'castle').thresholds.A10).toBe(false);
  });
});
