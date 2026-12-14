import { describe, expect, it } from 'vitest';

import { createDot } from './dot';
import type { Ruleset } from './ruleset';
import { Simulation } from './simulation';

/**
 * Behavior tests for the data-driven ruleset engine (spec §1.5). Every test drives
 * the public `Simulation` boundary — `step()` plus `getMatchResult()` /
 * `getMatchStatus()` — with a hand-built `Ruleset`, and asserts player-observable
 * outcomes (winner, reason, control score, remaining ticks). The engine itself is a
 * black box: no test reaches into `Ruleset`/`RulesState` shape or the evaluator.
 */

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

function scoreOf(sim: Simulation, side: string): number {
  const entry = sim.getMatchStatus().scores.find((e) => e.side === side);
  return entry ? entry.score : 0;
}

describe('ruleset engine — victory triggers', () => {
  it('declares the holder the winner once its control score reaches the target', () => {
    const ruleset: Ruleset = {
      timers: [],
      scoring: { perPointPerTick: 1, target: 5, pauseWhenContested: true },
      triggers: [
        {
          id: 'a-holds-koth',
          when: 'everyTick',
          conditions: [{ kind: 'sideScoreAtLeast', side: 'A', atLeast: 5 }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'hill', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' }],
      ruleset,
    });

    step(sim, 4);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'a-holds-koth' });
  });

  it('resolves the match when a round timer expires', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'round', kind: 'round', startTicks: 5 }],
      triggers: [
        {
          id: 'defender-holds',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerExpired', timerId: 'round' }],
          effects: [{ kind: 'declareVictory', side: 'B' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5, owner: 'A' }],
      ruleset,
    });

    step(sim, 4);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'defender-holds' });
  });

  it('fires a trigger only when all of its conditions hold (logical AND)', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'sweep-and-hold',
          when: 'everyTick',
          conditions: [
            { kind: 'countPointsOwnedBy', side: 'A', atLeast: 2 },
            { kind: 'timerElapsed', ticks: 3 },
          ],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [
        { id: 'p0', pos: { x: 0, y: 0 }, radius: 5, owner: 'A' },
        { id: 'p1', pos: { x: 100, y: 0 }, radius: 5, owner: 'A' },
      ],
      ruleset,
    });

    step(sim, 2); // both points owned, but the timer has not elapsed yet
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'sweep-and-hold' });
  });

  it('resolves a same-tick tie by ascending trigger id', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'zzz-b-wins',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'declareVictory', side: 'B' }],
          once: true,
          enabled: true,
        },
        {
          id: 'aaa-a-wins',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'aaa-a-wins' });
  });

  it('fires a disabled trigger only after another trigger activates it', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'aaa-win',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: false,
        },
        {
          id: 'bbb-gate',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'activateTrigger', triggerId: 'aaa-win' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 1); // the gate fires and enables the win trigger (already passed this tick)
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1); // now the win trigger is enabled and fires
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'aaa-win' });
  });

  it('ends the match as a draw on an endMatch effect', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'stop',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 2 }],
          effects: [{ kind: 'endMatch' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: null, reason: 'stop' });
  });
});

describe('ruleset engine — control-score accrual', () => {
  it('pauses score accrual while the point is contested and never resets it', () => {
    const ruleset: Ruleset = {
      timers: [],
      scoring: { perPointPerTick: 1, target: 1000, pauseWhenContested: true },
      triggers: [],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'hill', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' }],
      ruleset,
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 3);
    expect(scoreOf(sim, 'A')).toBe(3);

    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    step(sim, 3);
    expect(scoreOf(sim, 'A')).toBe(3); // paused while contested, not reset

    b.pos = { x: 100, y: 0 }; // walk the contester off the point
    step(sim, 2);
    expect(scoreOf(sim, 'A')).toBe(5); // resumes from where it paused
  });

  it('accrues score faster the more points a side holds (domination)', () => {
    function scoreAfter(owners: (string | null)[], ticks: number): number {
      const ruleset: Ruleset = {
        timers: [],
        scoring: { perPointPerTick: 1, target: 1000, pauseWhenContested: true },
        triggers: [],
      };
      const sim = new Simulation({
        sides: ['A', 'B'],
        capturePoints: owners.map((owner, i) => ({
          id: `p${i}`,
          pos: { x: i * 100, y: 0 },
          radius: 5,
          owner,
        })),
        ruleset,
      });
      step(sim, ticks);
      return scoreOf(sim, 'A');
    }

    const holdingOne = scoreAfter(['A', null], 10);
    const holdingTwo = scoreAfter(['A', 'A'], 10);

    expect(holdingOne).toBe(10);
    expect(holdingTwo).toBe(20); // two points accrue at twice the rate of one
  });
});

describe('ruleset engine — condition and effect vocabulary', () => {
  it('supports or / not compound conditions', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'win',
          when: 'everyTick',
          conditions: [
            {
              kind: 'or',
              children: [
                { kind: 'pointOwnedBy', pointId: 'p', side: 'B' }, // false: p is A's
                {
                  kind: 'not',
                  child: { kind: 'pointOwnedBy', pointId: 'p', side: 'B' }, // true
                },
              ],
            },
          ],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5, owner: 'A' }],
      ruleset,
    });

    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'win' });
  });

  it('drops a side per declareDefeat and wins only when one side is left (N sides)', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'a-out',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'declareDefeat', side: 'A' }],
          once: true,
          enabled: true,
        },
        {
          id: 'b-out',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 2 }],
          effects: [{ kind: 'declareDefeat', side: 'B' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B', 'C'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 1); // A defeated, but B and C remain
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1); // B defeated, C is the last side standing
    expect(sim.getMatchResult()).toEqual({ winner: 'C', reason: 'b-out' });
  });

  it('opens a point to capture via a setCapturable effect', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'unlock',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'setCapturable', pointId: 'p', sides: ['A'] }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      captureRate: 1,
      // starts capturable by nobody: A can only take it once `unlock` fires
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 10, owner: null, capturableBy: [] }],
      ruleset,
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: { x: 1, y: 0 }, maxHp: 1000 }));

    step(sim, 120);
    expect(sim.capturePoints[0]!.owner).toBe('A');
  });

  it('hands a point to a side with a setOwner effect, wiping out a capture under way', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        {
          id: 'hand-over',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 30 }],
          effects: [{ kind: 'setOwner', pointId: 'p', side: 'B' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      captureRate: 0.01,
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' }],
      ruleset,
    });
    // B stands on it alone, far too slowly to take it by capture before the hand-over.
    sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 0, y: 0 }, maxHp: 1000 }));

    step(sim, 29);
    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.capturePoints[0]!.captureProgress).toBeGreaterThan(0);

    step(sim, 2);
    const point = sim.capturePoints[0]!;
    expect(point.owner).toBe('B');
    expect(point.captureProgress).toBe(0);
    expect(point.capturingSide).toBeNull();
  });

  it('extends a round timer with an addTime effect so the buzzer fires later', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'round', kind: 'round', startTicks: 3 }],
      triggers: [
        {
          id: 'buzzer',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerExpired', timerId: 'round' }],
          effects: [{ kind: 'declareVictory', side: 'B' }],
          once: true,
          enabled: true,
        },
        {
          id: 'extend',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 1 }],
          effects: [{ kind: 'addTime', timerId: 'round', ticks: 10 }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 3); // without the +10 the buzzer would already have fired at tick 3
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 10); // the extended timer expires at tick 13
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'buzzer' });
  });

  it('fires a roundTimerAtMost trigger once the timer has counted down to the threshold, not while it stands still', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'hold', kind: 'round', startTicks: 10 }],
      triggers: [
        {
          id: 'halfway',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerAtMost', timerId: 'hold', ticks: 5 }],
          effects: [{ kind: 'declareVictory', side: 'A' }],
          once: true,
          enabled: true,
        },
        {
          id: 'pause',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 3 }],
          effects: [{ kind: 'stopTimer', timerId: 'hold' }],
          once: true,
          enabled: true,
        },
        {
          id: 'resume',
          when: 'everyTick',
          conditions: [{ kind: 'timerElapsed', ticks: 30 }],
          effects: [{ kind: 'startTimer', timerId: 'hold' }],
          once: true,
          enabled: true,
        },
      ],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5 }],
      ruleset,
    });

    step(sim, 30); // three ticks counted, then stopped: 7 left
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getMatchStatus().timers.find((t) => t.id === 'hold')!.remainingTicks).toBe(7);

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 1); // 5 left
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'halfway' });
  });
});

describe('ruleset engine — MatchStatus', () => {
  it('reports live control scores, remaining timer ticks, and point counts', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'round', kind: 'round', startTicks: 100 }],
      scoring: { perPointPerTick: 1, target: 1000, pauseWhenContested: true },
      triggers: [],
    };
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [
        { id: 'p0', pos: { x: 0, y: 0 }, radius: 5, owner: 'A' },
        { id: 'p1', pos: { x: 100, y: 0 }, radius: 5, owner: 'B' },
      ],
      ruleset,
    });

    step(sim, 3);
    const status = sim.getMatchStatus();
    expect(status.scores.find((e) => e.side === 'A')!.score).toBe(3);
    expect(status.pointsOwned.find((e) => e.side === 'A')!.count).toBe(1);
    expect(status.pointsOwned.find((e) => e.side === 'B')!.count).toBe(1);
    expect(status.timers.find((t) => t.id === 'round')!.remainingTicks).toBe(97);
    expect(status.result).toBeNull();
  });

  it('reports an empty ruleset status for a sim built without a ruleset', () => {
    const sim = new Simulation({
      sides: ['A', 'B'],
      capturePoints: [{ id: 'p', pos: { x: 0, y: 0 }, radius: 5, owner: 'A' }],
    });

    const status = sim.getMatchStatus();
    expect(status.timers).toEqual([]);
    expect(status.scores.find((e) => e.side === 'A')!.score).toBe(0);
    expect(status.pointsOwned.find((e) => e.side === 'A')!.count).toBe(1);
  });
});
