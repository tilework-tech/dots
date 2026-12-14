import { describe, expect, it } from 'vitest';

import type { SideId } from '../core/index';
import { teamColor } from './colors';
import type { Condition, Effect, Ruleset, Trigger } from '../core/ruleset';
import { hudPoints, hudRules, hudViewModel, STAR_RULE } from './hud';
import { linearCpMatchDefinition } from '../core/matchdef';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import type { HudPoint, HudSide, HudView } from './hud';

/** A side status cell with sensible defaults, so each test states only what it exercises. */
function side(s: SideId, pool: number, score = 0, captures = 0): HudSide {
  return { side: s, color: teamColor(s), pool, score, captures };
}

/** A running two-side match from side A's perspective; overrides state only what a test needs. */
function view(overrides: Partial<HudView> = {}): HudView {
  return {
    timeRemaining: 84,
    sides: [side('A', 42), side('B', 38)],
    localTeam: 'A',
    result: null,
    disconnected: false,
    overtime: false,
    ...overrides,
  };
}

describe('hudViewModel — clock', () => {
  it('projects the remaining seconds onto the clock readout', () => {
    expect(hudViewModel(view({ timeRemaining: 84 })).clock).toBe('01:24');
  });
});

describe('hudViewModel — side readouts', () => {
  it('reports each side reinforcement count in its team color', () => {
    const { sides } = hudViewModel(view({ sides: [side('A', 42), side('B', 38)] }));
    expect(sides.map((s) => [s.side, s.count, s.color])).toEqual([
      ['A', 42, teamColor('A')],
      ['B', 38, teamColor('B')],
    ]);
  });

  it("puts the local player's side on the left, so an online guest reads its own side first", () => {
    const { sides } = hudViewModel(view({ localTeam: 'B', sides: [side('A', 42), side('B', 38)] }));
    expect(sides.map((s) => [s.side, s.count, s.align])).toEqual([
      ['B', 38, 'left'],
      ['A', 42, 'right'],
    ]);
  });

  it('omits score and captures when zero, and carries them when present', () => {
    const { sides } = hudViewModel(view({ sides: [side('A', 42, 3, 0), side('B', 38, 0, 2)] }));
    expect(sides[0]).toMatchObject({ score: 3, captures: null });
    expect(sides[1]).toMatchObject({ score: null, captures: 2 });
  });
});

describe('hudViewModel — overtime', () => {
  it('flags overtime while the buzzer is held open', () => {
    expect(hudViewModel(view({ overtime: true })).overtime).toBe(true);
  });

  it('drops the overtime flag once the match has resolved', () => {
    const model = hudViewModel(view({ overtime: true, result: { winner: 'A', reason: 'buzzer' } }));
    expect(model.overtime).toBe(false);
  });
});

describe('hudViewModel — banner', () => {
  it('has no banner while the match is ongoing', () => {
    expect(hudViewModel(view()).banner).toBeNull();
  });

  it('reads a win from the local team perspective', () => {
    const model = hudViewModel(view({ localTeam: 'A', result: { winner: 'A', reason: 'groundOut' } }));
    expect(model.banner?.kind).toBe('win');
  });

  it('reads a loss when another side wins', () => {
    const model = hudViewModel(view({ localTeam: 'A', result: { winner: 'B', reason: 'capture' } }));
    expect(model.banner?.kind).toBe('lose');
  });

  it('reads a draw when there is no winner', () => {
    const model = hudViewModel(view({ result: { winner: null, reason: 'buzzer' } }));
    expect(model.banner?.kind).toBe('draw');
  });

  it('explains what counted at the buzzer in each mode', () => {
    const result = { winner: 'B', reason: 'buzzer' };
    const scoring = { target: 10_000, rates: [] };
    const ruleset = { timers: [], triggers: [rule('win-B', [{ kind: 'sideFlagCaptures', side: 'B', atLeast: 3 }], [])] };
    expect(hudViewModel(view({ result })).banner?.subtitle).toMatch(/partial captures/i);
    expect(hudViewModel(view({ result, scoring })).banner?.subtitle).toMatch(/score/i);
    expect(hudViewModel(view({ result, ruleset })).banner?.subtitle).toMatch(/flag/i);
    expect(hudViewModel(view({ result: { winner: null, reason: 'buzzer' } })).banner?.subtitle).toMatch(/tied/i);
  });

  it('names the team that reached the score or capture target', () => {
    const result = { winner: 'B', reason: 'win-B' };
    const scoring = { target: 9000, rates: [] };
    const ruleset = { timers: [], triggers: [rule('win-B', [{ kind: 'sideFlagCaptures', side: 'B', atLeast: 3 }], [])] };
    expect(hudViewModel(view({ result, scoring })).banner?.subtitle).toMatch(/enemy.*9,000 points/);
    expect(hudViewModel(view({ result, ruleset, localTeam: 'B' })).banner?.subtitle).toMatch(/You.*3 flags/);
    expect(hudViewModel(view({ result: { winner: 'B', reason: 'capture' } })).banner?.subtitle).toMatch(/enemy.*every point/);
  });

  it('distinguishes assault progress from a win on time', () => {
    const result = { winner: 'A', reason: 'assault-comparison' };
    const results = [{ side: 'A', progress: 3, ticks: 300 }, { side: 'B', progress: 2, ticks: 400 }];
    const assault = { attacker: 'B', round: 2, totalRounds: 2, setup: false, targetProgress: 3, targetGoal: null, results };
    expect(hudViewModel(view({ assault, result })).banner?.subtitle).toMatch(/more points/);
    expect(hudViewModel(view({ assault: { ...assault, targetGoal: 10 }, result })).banner?.subtitle).toMatch(/cart farther/);
    results[1]!.progress = 3;
    expect(hudViewModel(view({ assault, result })).banner?.subtitle).toMatch(/faster/);
  });

  it('falls back to a generic subtitle for an unknown end reason', () => {
    const model = hudViewModel(view({ result: { winner: 'A', reason: 'some-ruleset-trigger' } }));
    expect(model.banner?.subtitle).toBe('Match complete');
  });

  it('explains an authored end reason with the mission’s own outcome text', () => {
    const model = hudViewModel(
      view({ result: { winner: 'B', reason: 'outpostLost' }, outcomes: { outpostLost: 'The outpost fell' } }),
    );
    expect(model.banner).toMatchObject({ kind: 'lose', subtitle: 'The outpost fell' });
  });

  it('keeps the built-in subtitle for a reason the mission does not describe', () => {
    const model = hudViewModel(
      view({ result: { winner: 'A', reason: 'groundOut' }, outcomes: { outpostLost: 'The outpost fell' } }),
    );
    expect(model.banner?.subtitle).toBe('The enemy ran out of troops and reserves.');
  });

  it('does not mistake an object built-in for authored text when a reason is named like one', () => {
    const model = hudViewModel(
      view({ result: { winner: 'A', reason: 'constructor' }, outcomes: { outpostLost: 'The outpost fell' } }),
    );
    expect(model.banner?.subtitle).toBe('Match complete');
  });

  it('shows an opponent-left notice when a peer drops before the match resolves', () => {
    const model = hudViewModel(view({ disconnected: true }));
    expect(model.banner?.kind).toBe('disconnect');
  });

  it('lets a real result take precedence over a disconnect', () => {
    const model = hudViewModel(view({ disconnected: true, result: { winner: 'A', reason: 'buzzer' } }));
    expect(model.banner?.kind).toBe('win');
  });
});

describe('hudViewModel — objective', () => {
  it('has no objective for a mode without an assault', () => {
    expect(hudViewModel(view()).objective).toBeNull();
  });

  it('reads the local team as attacker or defender', () => {
    const attacking = hudViewModel(
      view({ localTeam: 'A', assault: { round: 1, totalRounds: 2, attacker: 'A', setup: false, targetProgress: null, targetGoal: null } }),
    );
    const defending = hudViewModel(
      view({ localTeam: 'A', assault: { round: 1, totalRounds: 2, attacker: 'B', setup: false, targetProgress: null, targetGoal: null } }),
    );
    expect(attacking.objective?.role).toBe('attack');
    expect(defending.objective?.role).toBe('defend');
  });

  it('carries the round and setup state', () => {
    const model = hudViewModel(
      view({ assault: { round: 1, totalRounds: 3, attacker: 'A', setup: true, targetProgress: null, targetGoal: null } }),
    );
    expect(model.objective).toMatchObject({ round: 1, totalRounds: 3, setup: true });
  });

  it('expresses a bounded target as a rounded percentage', () => {
    const model = hudViewModel(
      view({ assault: { round: 2, totalRounds: 2, attacker: 'A', setup: false, targetProgress: 1, targetGoal: 3 } }),
    );
    expect(model.objective).toMatchObject({ targetPercent: 33, targetPoints: null });
  });

  it('clamps a target that overshoots its goal to 100 percent', () => {
    const model = hudViewModel(
      view({ assault: { round: 2, totalRounds: 2, attacker: 'A', setup: false, targetProgress: 2400, targetGoal: 1800 } }),
    );
    expect(model.objective?.targetPercent).toBe(100);
  });

  it('reads a non-positive goal as raw points rather than dividing', () => {
    const model = hudViewModel(
      view({ assault: { round: 2, totalRounds: 2, attacker: 'A', setup: false, targetProgress: 5, targetGoal: 0 } }),
    );
    expect(model.objective).toMatchObject({ targetPercent: null, targetPoints: 5 });
  });

  it('expresses an unbounded target as raw points', () => {
    const model = hudViewModel(
      view({ assault: { round: 2, totalRounds: 2, attacker: 'A', setup: false, targetProgress: 3, targetGoal: null } }),
    );
    expect(model.objective).toMatchObject({ targetPercent: null, targetPoints: 3 });
  });

  it('shows no target before a benchmark exists', () => {
    const model = hudViewModel(
      view({ assault: { round: 1, totalRounds: 2, attacker: 'A', setup: false, targetProgress: null, targetGoal: 1800 } }),
    );
    expect(model.objective).toMatchObject({ targetPercent: null, targetPoints: null });
  });
});

describe('hudViewModel — control visibility', () => {
  it('offers the menu during play', () => {
    const model = hudViewModel(view({ showMenuButton: true }));
    expect(model.showMenuButton).toBe(true);
  });

  it('withdraws the menu once a result is up', () => {
    const model = hudViewModel(
      view({ showMenuButton: true, result: { winner: 'A', reason: 'buzzer' } }),
    );
    expect(model.showMenuButton).toBe(false);
  });

  it('hides the topbar menu but offers a banner exit when the opponent leaves', () => {
    const model = hudViewModel(view({ showMenuButton: true, disconnected: true }));
    expect(model.showMenuButton).toBe(false);
    expect(model.showResultActions).toBe(true);
    expect(model.showPlayAgain).toBe(false);
  });

  it('shows the result actions, including play again, only once resolved', () => {
    const playing = hudViewModel(view({ showResultButtons: true, showPlayAgain: true }));
    expect(playing.showResultActions).toBe(false);
    expect(playing.showPlayAgain).toBe(false);

    const resolved = hudViewModel(
      view({ showResultButtons: true, showPlayAgain: true, result: { winner: 'A', reason: 'buzzer' } }),
    );
    expect(resolved.showResultActions).toBe(true);
    expect(resolved.showPlayAgain).toBe(true);
  });

  it('keeps the result actions hidden when a resolved match never arms them', () => {
    const model = hudViewModel(
      view({ showResultButtons: false, result: { winner: 'A', reason: 'buzzer' } }),
    );
    expect(model.showResultActions).toBe(false);
  });
});

describe('hudViewModel — mission line', () => {
  it('has no mission line when no objective is set', () => {
    expect(hudViewModel(view()).mission).toBeNull();
  });

  it('shows the current objective text on its own', () => {
    const model = hudViewModel(view({ mission: { text: 'Hold the outpost', progress: null } }));
    expect(model.mission?.text).toBe('Hold the outpost');
    expect(model.mission?.counters).toEqual([]);
  });

  it('withdraws the mission line once the match has resolved', () => {
    const model = hudViewModel(
      view({ mission: { text: 'Fall back west', progress: { done: 1, target: 3 } }, result: { winner: 'B', reason: 'overrun' } }),
    );
    expect(model.mission).toBeNull();
  });

  it('reads an objective counter as done over target', () => {
    const model = hudViewModel(view({ mission: { text: 'Fall back west', progress: { done: 2, target: 3 } } }));
    expect(counterTexts(model)).toEqual(['2 / 3']);
  });

  it('reads a counter with no target as the bare count, so no number is held out as the goal', () => {
    const model = hudViewModel(view({ mission: { text: 'Bring everyone home', progress: { done: 7, label: 'in Wendle' }, also: [{ done: 1, target: 4, label: 'lost' }] } }));
    expect(model.mission?.progress).toBe('in Wendle 7 · lost 1 / 4');
  });

  it('reads every part of a several-part objective, each named, so a filled part does not read as the whole goal', () => {
    const model = hudViewModel(
      view({
        mission: {
          text: 'Get them over the river',
          progress: { done: 10, target: 10, label: 'wagons' },
          also: [{ done: 3, target: 15, label: 'soldiers' }],
        },
      }),
    );
    expect(counterTexts(model)).toEqual(['wagons 10 / 10', 'soldiers 3 / 15']);
  });

  it('reads the further counters of an objective that has no first counter', () => {
    const model = hudViewModel(view({ mission: { text: 'Hold on', progress: null, also: [{ done: 3, target: 15, label: 'soldiers' }] } }));
    expect(counterTexts(model)).toEqual(['soldiers 3 / 15']);
  });
});

/** A one-trigger-per-rule ruleset fixture; `objective` is the setObjective the mission shows. */
function rules(objective: Effect & { kind: 'setObjective' }, triggers: Trigger[] = []): Ruleset {
  return {
    timers: [{ id: 'cut-off', kind: 'clock', startTicks: 75 * 60 }, { id: 'hold', kind: 'clock', startTicks: 90 * 60 }],
    triggers: [rule('show', [], [objective]), ...triggers],
  };
}
function rule(id: string, conditions: Condition[], effects: Effect[]): Trigger {
  return { id, when: 'everyTick', conditions, effects, once: true, enabled: true };
}
const loses = (id: string, ...conditions: Condition[]): Trigger => rule(id, conditions, [{ kind: 'declareVictory', side: 'B', reason: id }]);
const wins = (id: string, ...conditions: Condition[]): Trigger => rule(id, conditions, [{ kind: 'declareVictory', side: 'A', reason: id }]);
const counterTexts = (model: ReturnType<typeof hudViewModel>) => model.mission?.counters.map((c) => c.text) ?? [];
const levels = (model: ReturnType<typeof hudViewModel>) => model.mission?.counters.map((c) => c.level) ?? [];

describe('hudViewModel — loss warnings', () => {
  const RIDGE_TEXT = 'Get the wounded off the western edge';
  const ridge = rules(
    { kind: 'setObjective', text: RIDGE_TEXT, counter: { kind: 'evacuated', side: 'A', target: 14 }, also: [{ kind: 'lost', side: 'A', target: 5, label: 'lost' }] },
    [loses('d-wounded-lost', { kind: 'lostAtLeast', side: 'A', atLeast: 5, role: 'civilian' }), wins('w', { kind: 'evacuatedAtLeast', side: 'A', atLeast: 14 })],
  );
  const ridgeAt = (lost: number) =>
    hudViewModel(view({ ruleset: ridge, mission: { text: RIDGE_TEXT, progress: { done: 3, target: 14 }, also: [{ done: lost, target: 5, label: 'lost' }] } }));

  it('stays calm while few of the losses the mission allows have happened', () => {
    expect(levels(ridgeAt(0))).toEqual(['calm', 'calm']);
    expect(levels(ridgeAt(1))).toEqual(['calm', 'calm']);
    expect(ridgeAt(1).alerts).toEqual([]);
  });

  it('colours the counter once half the losses the mission allows are gone, but holds the warning back while the loss is not yet close', () => {
    const model = ridgeAt(2);
    expect(levels(model)).toEqual(['calm', 'warn']);
    expect(model.alerts).toEqual([]);
  });

  it('warns when the loss is close: two more of five', () => {
    const model = ridgeAt(3);
    expect(levels(model)).toEqual(['calm', 'warn']);
    expect(model.alerts).toEqual([{ level: 'warn', text: '2 more and the mission fails.' }]);
  });

  it.each([
    [2, 1], [3, 1], [4, 2], [5, 2], [7, 2], [8, 2], [16, 3], [18, 3],
  ])('warns of a pool of %i only with %i or fewer left', (target, close) => {
    const text = 'Keep them safe';
    const rs = rules({ kind: 'setObjective', text, counter: { kind: 'lost', side: 'A', target } }, [loses('lost', { kind: 'lostAtLeast', side: 'A', atLeast: target })]);
    const at = (done: number) => hudViewModel(view({ ruleset: rs, mission: { text, progress: { done, target } } }));
    expect(at(target - close - 1).alerts).toEqual([]);
    expect(at(target - close).alerts).toEqual([{ level: close === 1 ? 'danger' : 'warn', text: `${close} more and the mission fails.` }]);
    expect(at(target - 1).alerts.map((a) => a.level)).toEqual(['danger']);
  });

  it('turns to danger when the next loss ends the mission', () => {
    const model = ridgeAt(4);
    expect(levels(model)).toEqual(['calm', 'danger']);
    expect(model.alerts).toEqual([{ level: 'danger', text: '1 more and the mission fails.' }]);
  });

  it('never warns on a goal counter, however full', () => {
    const model = hudViewModel(view({ ruleset: ridge, mission: { text: RIDGE_TEXT, progress: { done: 13, target: 14 }, also: [{ done: 0, target: 5, label: 'lost' }] } }));
    expect(levels(model)).toEqual(['calm', 'calm']);
    expect(model.alerts).toEqual([]);
  });

  it('never warns on the enemy\'s losses that win the mission', () => {
    const hunt = rules({ kind: 'setObjective', text: 'Take the deer', counter: { kind: 'lost', side: 'W', target: 3 } }, [
      wins('caught', { kind: 'lostAtLeast', side: 'W', atLeast: 3 }),
    ]);
    const model = hudViewModel(view({ ruleset: hunt, mission: { text: 'Take the deer', progress: { done: 2, target: 3 } } }));
    expect(levels(model)).toEqual(['calm']);
    expect(counterTexts(model)).toEqual(['taken 2 / 3']);
  });

  it('counts down a deadline clock that loses the mission, as time left', () => {
    const text = 'Fall back west before the road is cut';
    const outpost = rules(
      { kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'A', target: 10, label: 'away' }, also: [{ kind: 'timer', timerId: 'cut-off', label: 'road cut' }] },
      [loses('e-cut-off', { kind: 'roundTimerExpired', timerId: 'cut-off' })],
    );
    const at = (run: number) => hudViewModel(view({ ruleset: outpost, mission: { text, progress: { done: 4, target: 10, label: 'away' }, also: [{ done: run, target: 75, label: 'road cut' }] } }));
    expect(counterTexts(at(5))).toEqual(['away 4 / 10', 'road cut in 1:10']);
    expect(levels(at(5))).toEqual(['calm', 'calm']);
    expect(levels(at(40))[1]).toBe('warn');
    expect(at(65).alerts).toEqual([{ level: 'danger', text: 'The road closes in 10 seconds.' }]);
  });

  it('names a hold clock that wins the mission as time held', () => {
    const text = 'Hold the outpost';
    const hold = rules({ kind: 'setObjective', text, counter: { kind: 'timer', timerId: 'hold' } }, [wins('held', { kind: 'roundTimerExpired', timerId: 'hold' })]);
    const model = hudViewModel(view({ ruleset: hold, mission: { text, progress: { done: 30, target: 90 } } }));
    expect(counterTexts(model)).toEqual(['held 0:30 / 1:30']);
    expect(levels(model)).toEqual(['calm']);
  });

  it('names every unlabelled count by what it counts', () => {
    const text = 'Take the squares';
    const squares = rules({ kind: 'setObjective', text, counter: { kind: 'pointsOwned', side: 'A', pointIds: ['a', 'b', 'c'] }, also: [{ kind: 'evacuated', side: 'A', target: 8 }] });
    const model = hudViewModel(view({ ruleset: squares, mission: { text, progress: { done: 1, target: 3 }, also: [{ done: 2, target: 8 }] } }));
    expect(counterTexts(model)).toEqual(['taken 1 / 3', 'away 2 / 8']);
  });
});

describe('hudViewModel — must-hold points', () => {
  const text = 'Hold the outpost';
  const outpost = rules({ kind: 'setObjective', text }, [loses('c-outpost-lost', { kind: 'pointOwnedBy', pointId: 'outpost', side: 'B' })]);
  const point = (over: Partial<HudPoint>): HudPoint => ({ id: 'outpost', owner: 'A', capturingSide: null, captureProgress: 0, present: { A: 0, B: 0 }, ...over });
  const at = (p: HudPoint, armed = true) =>
    hudViewModel(view({ ruleset: outpost, mission: { text, progress: null }, points: [p], capture: { rate: 0.08, crowd: 4 }, armed: () => armed }));

  it('says nothing while the point is safe', () => {
    expect(at(point({ present: { A: 6, B: 0 } })).alerts).toEqual([]);
  });

  it('counts down to the fall while the enemy alone is taking it', () => {
    expect(at(point({ capturingSide: 'B', captureProgress: 0.5, present: { A: 0, B: 2 } })).alerts).toEqual([
      { level: 'danger', text: 'Outpost falls in 4 seconds.' },
    ]);
    expect(at(point({ capturingSide: 'B', captureProgress: 0.2, present: { A: 0, B: 9 } })).alerts).toEqual([
      { level: 'danger', text: 'Outpost falls in 3 seconds.' },
    ]);
  });

  it('warns while the enemy stands on it but defenders hold the clock', () => {
    expect(at(point({ capturingSide: 'B', captureProgress: 0.6, present: { A: 1, B: 3 } })).alerts).toEqual([
      { level: 'warn', text: 'The capture of Outpost stopped at 60%.' },
    ]);
  });

  it('drops the warning once losing the point no longer fails the mission', () => {
    expect(at(point({ capturingSide: 'B', captureProgress: 0.5, present: { A: 0, B: 2 } }), false).alerts).toEqual([]);
  });
});

describe('hudViewModel — a skirmish base', () => {
  // Linear control points: whoever owns all five points wins.
  const skirmish: Ruleset = {
    timers: [],
    triggers: (['A', 'B'] as const).map((s) => rule(`win-${s}`, [{ kind: 'countPointsOwnedBy', side: s, atLeast: 5 }], [{ kind: 'declareVictory', side: s, reason: 'capture' }])),
  };
  const p = (id: string, owner: SideId | null, over: Partial<HudPoint> = {}): HudPoint => ({ id, owner, capturingSide: null, captureProgress: 0, present: { A: 0, B: 0 }, ...over });
  const at = (base: HudPoint, enemyPoints = 4) =>
    hudViewModel(view({ ruleset: skirmish, capture: { rate: 0.15, crowd: 6 }, points: [base, ...['cp-1', 'cp-2', 'cp-3', 'cp-4'].map((id, k) => p(id, k < 4 - enemyPoints ? 'A' : 'B'))] }));

  it('says nothing while the enemy is more than one point from winning', () => {
    expect(at(p('cp-0', 'A'), 3).alerts).toEqual([]);
  });

  it('warns that the base is the last point once the enemy holds every other one', () => {
    expect(at(p('cp-0', 'A')).alerts).toEqual([{ level: 'warn', text: 'Defend your base. It’s your last point.' }]);
  });

  it('keeps the deciding last-point rule visible when enemies are nearby', () => {
    expect(at(p('cp-0', 'A', { nearby: { B: 1 } })).alerts).toEqual([
      { level: 'warn', text: 'Defend your base. It’s your last point.' },
    ]);
  });

  it('counts down to the base falling while the enemy alone stands on it', () => {
    // 90% left at 0.15 per second per dot, 3 dots: 0.9 / 0.45 = 2 s.
    expect(at(p('cp-0', 'A', { capturingSide: 'B', captureProgress: 0.1, present: { A: 0, B: 3 } })).alerts[0]).toEqual({ level: 'danger', text: 'Your base falls in 2 seconds.' });
  });

  it('says the base is contested while defenders stand on it too', () => {
    expect(at(p('cp-0', 'A', { capturingSide: 'B', captureProgress: 0.4, present: { A: 2, B: 3 } })).alerts[0]).toEqual({ level: 'warn', text: 'You stopped the capture of your base at 40%.' });
  });
});

describe('hudViewModel — labels', () => {
  it('names each side\'s reserve count', () => {
    expect(hudViewModel(view()).sides.map((s) => s.label)).toEqual(['Your reserves', 'Enemy reserves']);
  });

  it('gives a skirmish an objective line counting the points held', () => {
    const p = (id: string, owner: SideId | null): HudPoint => ({ id, owner, capturingSide: null, captureProgress: 0, present: { A: 0, B: 0 } });
    const model = hudViewModel(view({ points: [p('a', 'A'), p('b', 'A'), p('c', null), p('d', 'B'), p('e', 'B')] }));
    expect(model.mission?.text).toBe('Capture the control points.');
    expect(counterTexts(model)).toEqual(['You hold 2 of 5.']);
  });
});

describe('hudViewModel — reserves', () => {
  /** The reserve readouts a match shows at its start, by side: the count, or null where none is shown. */
  const reserves = (def: Parameters<typeof hudRules>[0], pools: Record<SideId, number>) =>
    Object.fromEntries(
      hudViewModel(view({ ...hudRules(def), sides: Object.entries(pools).map(([s, pool]) => side(s, pool)) })).sides.map((s) => [s.side, s.count]),
    );
  const mission = (id: string) => scenarioMatchDefinition(getScenario(id)!, 1, 'medium');

  it('shows no reserves in a mission where neither side has any', () => {
    expect(reserves(mission('hunt'), { A: 0, B: 0 })).toEqual({ A: null, B: null });
  });

  const enemyReserves = () => {
    const def = mission('hunt');
    def.tuning.sideForces = { A: { armySize: 0, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 8 } };
    return def;
  };

  it('shows reserves only for the side that has them', () => {
    expect(reserves(enemyReserves(), { A: 0, B: 8 })).toEqual({ A: null, B: 8 });
  });

  it('keeps showing a side\'s reserves once they run out', () => {
    expect(reserves(enemyReserves(), { A: 0, B: 0 })).toEqual({ A: null, B: 0 });
  });

  it('shows both sides\' reserves in a skirmish', () => {
    expect(reserves(linearCpMatchDefinition({ seed: 7 }), { A: 40, B: 38 })).toEqual({ A: 40, B: 38 });
  });
});

describe('hudViewModel — result screen', () => {
  const won = { winner: 'A', reason: 'withdrew' } as const;
  const lost = { winner: 'B', reason: 'overrun' } as const;
  const stats = (lostDots: number, force = 40) => ({ seconds: 151, lost: lostDots, killed: 24, force });
  const card = (over: Partial<HudView>) => hudViewModel(view({ showResultButtons: true, showPlayAgain: true, ...over })).result;

  it('has no result card while the match runs', () => {
    expect(card({ stats: stats(3) })).toBeNull();
  });

  it('reports the time, the dots lost and the enemy dots killed', () => {
    expect(card({ result: won, stats: stats(3) })?.stats).toEqual([
      { label: 'Time', value: '2:31' },
      { label: 'Your losses', value: '3' },
      { label: 'Enemy losses', value: '24' },
    ]);
  });

  it.each([
    ['Play vs AI', true, ['menu', 'retry']],
    ['multiplayer', false, ['menu']],
  ] as const)('shows stats and actions without a rating after winning in %s', (_, showPlayAgain, actions) => {
    const result = card({ result: won, stats: stats(3), showPlayAgain });
    expect(result?.stats.map(stat => stat.value)).toEqual(['2:31', '3', '24']);
    expect(result?.actions).toEqual(actions);
    expect(result?.stars).toBeNull();
    expect(result?.starNote).toBeNull();
  });

  const mission = (over: Partial<HudView>) => card({ ...over, campaign: true });

  it('rates a campaign win in stars by the share of the force lost', () => {
    expect(mission({ result: won, stats: stats(4) })?.stars).toBe(3);
    expect(mission({ result: won, stats: stats(5) })?.stars).toBe(2);
    expect(mission({ result: won, stats: stats(16) })?.stars).toBe(2);
    expect(mission({ result: won, stats: stats(17) })?.stars).toBe(1);
    expect(mission({ result: won, stats: stats(60) })?.stars).toBe(1);
  });

  it('says on a win what each star needs, and how much of the force this win lost', () => {
    const note = mission({ result: won, stats: stats(17) })?.starNote ?? '';

    expect(note).toMatch(/43%/);
    expect(note).toMatch(/3 stars[^·]*10%/);
    expect(note).toMatch(/2 stars[^·]*40%/);
    expect(mission({ result: lost, stats: stats(0) })?.starNote).toBeNull();
  });

  it('states the same star thresholds before a mission as the result screen awards', () => {
    expect(STAR_RULE).toMatch(/win.*at least 1 star/i);
    expect(STAR_RULE).toMatch(/3[^,]*10%/);
    expect(STAR_RULE).toMatch(/2[^,]*40%/);
    expect(mission({ result: won, stats: stats(4) })?.stars).toBe(3);
    expect(mission({ result: won, stats: stats(16) })?.stars).toBe(2);
  });

  it('gives a loss no stars', () => {
    expect(mission({ result: lost, stats: stats(0) })?.stars).toBeNull();
  });

  it('leads a campaign win with Next mission, beside Retry and Map', () => {
    const c = mission({ result: won, stats: stats(3), nextMission: true, exitTo: 'map' });
    expect(c?.actions).toEqual(['map', 'retry', 'next']);
    expect(c?.primary).toBe('next');
  });

  it('leads a loss with Retry, and offers no Next', () => {
    const c = mission({ result: lost, stats: stats(3), nextMission: true, exitTo: 'map' });
    expect(c?.actions).toEqual(['map', 'retry']);
    expect(c?.primary).toBe('retry');
  });

  it('keeps a skirmish to Menu and Play again', () => {
    const c = card({ result: won, stats: stats(3) });
    expect(c?.actions).toEqual(['menu', 'retry']);
    expect(c?.primary).toBe('retry');
  });

  it('offers only the exit online, where there is no rematch', () => {
    const c = card({ result: lost, showPlayAgain: false });
    expect(c?.actions).toEqual(['menu']);
    expect(c?.primary).toBe('menu');
    expect(c?.stats).toEqual([]);
  });
});

describe('hudViewModel — derived warning grammar', () => {
  it.each([
    ['rams lost', 'ram lost', 'rams lost'],
    ['wagons', 'wagon', 'wagons'],
    ['soldiers', 'soldier', 'soldiers'],
    ['gate', 'gate', 'gates'],
    ['townsfolk', 'townsfolk', 'townsfolk'],
    ['reports lost', 'report lost', 'reports lost'],
    ['away', 'away', 'away'],
  ])('counts remaining %s with the appropriate noun form', (label, one, many) => {
    const text = 'Keep them safe';
    const rs = rules({ kind: 'setObjective', text, counter: { kind: 'lost', side: 'A', target: 4, label } }, [loses('lost', { kind: 'lostAtLeast', side: 'A', atLeast: 4 })]);
    const at = (done: number) => hudViewModel(view({ ruleset: rs, mission: { text, progress: { done, target: 4, label } } }));
    expect(at(3).alerts[0]?.text).toBe(`1 more ${one} and the mission fails.`);
    expect(at(2).alerts[0]?.text).toBe(`2 more ${many} and the mission fails.`);
    expect(at(1).alerts).toEqual([]);
    expect(at(4).alerts[0]?.text).toBe('The mission failed.');
  });

  it.each([
    ['road cut', 'The road closes'], ['gates shut', 'The gates close'], ['line moves on', 'The line moves on'],
    ['riders', 'The riders close the pass'], ['nightfall', 'Night falls'],
  ])('keeps the deadline event %s while counting seconds', (label, event) => {
    const text = 'Fall back';
    const rs = rules({ kind: 'setObjective', text, counter: { kind: 'timer', timerId: 'cut-off', label } }, [loses('late', { kind: 'roundTimerExpired', timerId: 'cut-off' })]);
    const at = (done: number) => hudViewModel(view({ ruleset: rs, mission: { text, progress: { done, target: 75, label } } }));
    expect(at(74).alerts[0]?.text).toBe(`${event} in 1 second.`);
    expect(at(73).alerts[0]?.text).toBe(`${event} in 2 seconds.`);
    expect(at(75).alerts[0]?.text).toBe(`${event} in 0 seconds.`);
  });

  it.each([
    ['through', '1 more wagon gets through and the mission fails.', '2 more wagons get through and the mission fails.'],
    ['burned', '1 more landmark burns and the mission fails.', '2 more landmarks burn and the mission fails.'],
    ['carted off', '1 more cartload taken and the mission fails.', '2 more cartloads taken and the mission fails.'],
  ])('explains what counts toward the %s limit', (label, one, many) => {
    const text = 'Stop them';
    const rs = rules({ kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'B', target: 4, label } }, [loses('lost', { kind: 'evacuatedAtLeast', side: 'B', atLeast: 4 })]);
    const at = (done: number) => hudViewModel(view({ ruleset: rs, mission: { text, progress: { done, target: 4, label } } }));
    expect(at(3).alerts[0]?.text).toBe(one);
    expect(at(2).alerts[0]?.text).toBe(many);
  });

  it('counts seconds until a capture point falls', () => {
    const text = 'Hold the outpost';
    const rs = rules({ kind: 'setObjective', text }, [loses('captured', { kind: 'pointOwnedBy', pointId: 'outpost', side: 'B' })]);
    const at = (captureProgress: number) => hudViewModel(view({ ruleset: rs, mission: { text, progress: null }, capture: { rate: 0.1, crowd: 1 }, points: [{ id: 'outpost', owner: 'A', capturingSide: 'B', captureProgress, present: { B: 1 } }] }));
    expect(at(0.9).alerts[0]?.text).toBe('Outpost falls in 1 second.');
    expect(at(0.8).alerts[0]?.text).toBe('Outpost falls in 2 seconds.');
  });
});

describe('hudViewModel — review fixes', () => {
  it('raises no deadline warning from a rule that also needs something else to happen', () => {
    const text = 'Hold the ford';
    const ford = rules({ kind: 'setObjective', text, counter: { kind: 'timer', timerId: 'cut-off', label: 'road cut' } }, [
      loses('cut', { kind: 'roundTimerExpired', timerId: 'cut-off' }, { kind: 'countInRegion', side: 'B', regionId: 'ford', atLeast: 1 }),
    ]);
    const model = hudViewModel(view({ ruleset: ford, mission: { text, progress: { done: 70, target: 75, label: 'road cut' } } }));
    expect(model.alerts).toEqual([]);
  });

  it('still warns through an either-or loss rule', () => {
    const text = 'Hold the ford';
    const ford = rules({ kind: 'setObjective', text, counter: { kind: 'timer', timerId: 'cut-off', label: 'road cut' } }, [
      loses('cut', { kind: 'or', children: [{ kind: 'roundTimerExpired', timerId: 'cut-off' }, { kind: 'countInRegion', side: 'B', regionId: 'ford', atLeast: 1 }] }),
    ]);
    const model = hudViewModel(view({ ruleset: ford, mission: { text, progress: { done: 70, target: 75, label: 'road cut' } } }));
    expect(model.alerts).toEqual([{ level: 'danger', text: 'The road closes in 5 seconds.' }]);
  });
});

describe('hudPoints', () => {
  it('counts only the dots of the listed sides standing on each point', () => {
    const point = { id: 'outpost', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' as SideId, capturingSide: 'B' as SideId, captureProgress: 0.5 };
    const dot = (side: SideId, x: number, hp = 1) => ({ side, pos: { x, y: 0 }, hp });
    const [p] = hudPoints([point], [dot('B', 1), dot('B', 2), dot('W', 3), dot('A', 50), dot('A', 4, 0)], ['A', 'B']);
    expect(p!.present).toEqual({ B: 2 });
  });
});


describe('playtest 3 HUD readability', () => {
  it('labels a finite clock and hides an unlimited one', () => {
    expect(hudViewModel(view()).clockLabel).toBe('Time left');
    expect(hudViewModel(view({ timeRemaining: Infinity })).clockLabel).toBeNull();
  });

  it('labels reserves from the guest perspective', () => {
    expect(hudViewModel(view({ localTeam: 'B' })).sides.map(s => [s.side, s.label])).toEqual([
      ['B', 'Your reserves'], ['A', 'Enemy reserves'],
    ]);
  });

  it('shows an unbounded evacuation as a share of surviving people, not a secret win target', () => {
    const text = 'Get everyone away';
    const ruleset = rules({ kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'A', label: 'off the west edge' } });
    const model = hudViewModel(view({ ruleset, mission: { text, progress: { done: 9, label: 'off the west edge' } }, stats: { force: 15, lost: 2, killed: 0, seconds: 1 } }));
    expect(counterTexts(model)).toEqual(['off the west edge 9 / 13 survivors']);
  });

  it('does not use the entire army as the total for a role-specific evacuation', () => {
    const text = 'Get the wounded away';
    const ruleset = rules({ kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'A', role: 'civilian', label: 'wounded away' } });
    const model = hudViewModel(view({ ruleset, mission: { text, progress: { done: 3, label: 'wounded away' } }, stats: { force: 15, lost: 2, killed: 0, seconds: 1 } }));
    expect(counterTexts(model)).toEqual(['wounded away 3']);
  });

  it('calls a generic deadline time left while keeping its exact remaining duration', () => {
    const text = 'Get home';
    const ruleset = rules({ kind: 'setObjective', text, counter: { kind: 'timer', timerId: 'cut-off', label: 'time' } }, [loses('dark', { kind: 'roundTimerExpired', timerId: 'cut-off' })]);
    const model = hudViewModel(view({ ruleset, mission: { text, progress: { done: 10, target: 75, label: 'time' } } }));
    expect(counterTexts(model)).toEqual(['time left 1:05']);
  });

  const point = { id: 'keep', pos: { x: 0, y: 0 }, radius: 10, owner: 'A' as SideId, capturingSide: null, captureProgress: 0 };
  const ruleset = rules({ kind: 'setObjective', text: 'Hold the keep' }, [loses('fallen', { kind: 'pointOwnedBy', pointId: 'keep', side: 'B' })]);
  const dot = (side: SideId, x: number, hp = 10) => ({ side, pos: { x, y: 0 }, hp });
  const at = (dots: ReturnType<typeof dot>[], armed = true, canSee?: (d: ReturnType<typeof dot>) => boolean) => hudViewModel(view({ ruleset, points: hudPoints([point], dots, ['A', 'B'], canSee), armed: () => armed }));

  it('warns from visible enemy proximity before the short capture clock starts', () => {
    // At the normal 10 world-units/s, 80 units outside the point is eight seconds away.
    expect(at([dot('A', 0), dot('B', 90)]).alerts).toEqual([{ level: 'warn', text: 'The enemy is near Keep. Send help.' }]);
    expect(at([dot('A', 0), dot('B', 91)]).alerts).toEqual([]);
  });

  it('warns during a fresh contest with no active capturer, before defenders collapse', () => {
    expect(at([dot('A', 0), dot('B', 1)]).alerts).toEqual([{ level: 'warn', text: 'Send help. The enemy is attacking Keep.' }]);
    expect(at([dot('A', 0), dot('B', 1), dot('B', 2)]).alerts).toEqual([{ level: 'danger', text: 'Send help to Keep. It’s 1 against 2.' }]);
  });

  it('keeps hidden, dead and disarmed threats quiet', () => {
    expect(at([dot('A', 0), dot('B', 90)], true, d => d.side === 'A').alerts).toEqual([]);
    expect(at([dot('A', 0), dot('B', 1)], true, d => d.side === 'A').alerts).toEqual([]);
    expect(at([dot('A', 0), dot('B', 90, 0)]).alerts).toEqual([]);
    expect(at([dot('A', 0), dot('B', 0)], false).alerts).toEqual([]);
    expect(at([dot('A', 0)]).alerts).toEqual([]);
  });
});


it('never borrows local force statistics for enemy evacuation totals', () => {
  const text = 'Stop the convoy';
  const ruleset = rules({ kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'B', label: 'through' } });
  expect(counterTexts(hudViewModel(view({ ruleset, mission: { text, progress: { done: 3, label: 'through' } }, stats: { force: 15, lost: 2, killed: 0, seconds: 1 } })))).toEqual(['through 3']);
});

it('keeps a rescued deadline counting down after its loss is disarmed, without alarming', () => {
  const text = 'Bring the townsfolk inside';
  const rs = rules({ kind: 'setObjective', text, counter: {kind:'timer',timerId:'shut',label:'gates shut'} }, [loses('shut-out', {kind:'roundTimerExpired',timerId:'shut'})]);
  const model = hudViewModel(view({ruleset:rs, armed:()=>false, mission:{text,progress:{done:20,target:60,label:'gates shut'}}}));
  expect(counterTexts(model)).toEqual(['gates shut in 0:40']);
  expect(model.alerts).toEqual([]);
  expect(model.mission?.counters[0]?.level).toBe('calm');
});

describe('hudViewModel — the clock shows the deadline that binds first', () => {
  const text = 'Hold the road';
  const deadline = (hud?: Ruleset['hud']): Ruleset => ({
    timers: [{ id: 'cut-off', kind: 'clock', startTicks: 75 * 60 }, { id: 'hold', kind: 'clock', startTicks: 90 * 60 }],
    triggers: [
      rule('show', [], [{ kind: 'setObjective', text }]),
      loses('cut', { kind: 'roundTimerExpired', timerId: 'cut-off' }),
      wins('held', { kind: 'roundTimerExpired', timerId: 'hold' }),
    ],
    ...(hud === undefined ? {} : { hud }),
  });
  const timers = [{ id: 'cut-off', remainingTicks: 40 * 60 }, { id: 'hold', remainingTicks: 20 * 60 }];

  it('counts down to a loss deadline nearer than the time limit, when the mission asks for it', () => {
    const model = hudViewModel(view({ timeRemaining: 200, ruleset: deadline({ clock: 'binding' }), timers, mission: { text, progress: null } }));
    expect(model.clock).toBe(hudViewModel(view({ timeRemaining: 40 })).clock);
  });

  it('keeps the time limit when it binds first', () => {
    const model = hudViewModel(view({ timeRemaining: 30, ruleset: deadline({ clock: 'binding' }), timers, mission: { text, progress: null } }));
    expect(model.clock).toBe(hudViewModel(view({ timeRemaining: 30 })).clock);
  });

  it('ignores a disarmed loss deadline, a paused one, and a timer that wins', () => {
    const disarmed = hudViewModel(view({ timeRemaining: 200, ruleset: deadline({ clock: 'binding' }), timers, armed: (id) => id !== 'cut', mission: { text, progress: null } }));
    const paused = hudViewModel(view({ timeRemaining: 200, ruleset: deadline({ clock: 'binding' }), timers: [timers[1]!], mission: { text, progress: null } }));
    expect(disarmed.clock).toBe(hudViewModel(view({ timeRemaining: 200 })).clock);
    expect(paused.clock).toBe(hudViewModel(view({ timeRemaining: 200 })).clock);
  });

  it('shows the time limit for a mission that does not ask for it', () => {
    const model = hudViewModel(view({ timeRemaining: 200, ruleset: deadline(), timers, mission: { text, progress: null } }));
    expect(model.clock).toBe(hudViewModel(view({ timeRemaining: 200 })).clock);
  });
});
