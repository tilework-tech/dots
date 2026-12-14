import { describe, expect, it } from 'vitest';

import type { MatchStatus, SideId } from '../core/index';
import type { Condition, Effect, Ruleset, Trigger } from '../core/ruleset';
import { teamColor } from './colors';
import { formatClock, hudSidesFromStatus, hudViewModel } from './hud';
import type { HudView } from './hud';

describe('formatClock', () => {
  it('formats a whole-minute remaining time as mm:ss', () => {
    expect(formatClock(600)).toBe('10:00');
  });

  it('formats seconds with a leading minute and zero-padding', () => {
    expect(formatClock(65)).toBe('01:05');
  });

  it('formats zero as 00:00', () => {
    expect(formatClock(0)).toBe('00:00');
  });

  it('clamps a negative remaining time to 00:00', () => {
    expect(formatClock(-5)).toBe('00:00');
  });

  it('floors a fractional remaining time to whole seconds', () => {
    expect(formatClock(9.9)).toBe('00:09');
  });

  it('renders an infinite time limit (no buzzer) as a dashed clock', () => {
    expect(formatClock(Infinity)).toBe('--:--');
  });
});

describe('hudSidesFromStatus (MatchStatus → per-side HUD model)', () => {
  it('merges each side’s pool with its score and flag captures from the status', () => {
    const status: MatchStatus = {
      timers: [],
      scores: [
        { side: 'A', score: 12 },
        { side: 'B', score: 5 },
      ],
      pointsOwned: [
        { side: 'A', count: 3 },
        { side: 'B', count: 1 },
      ],
      flagCaptures: [
        { side: 'A', captures: 2 },
        { side: 'B', captures: 0 },
      ],
      payloads: [],
      result: null,
      overtime: false,
    };

    const sides = hudSidesFromStatus(status, [
      { side: 'A', pool: 40 },
      { side: 'B', pool: 30 },
    ]);

    const a = sides.find((s) => s.side === 'A')!;
    expect(a.pool).toBe(40);
    expect(a.score).toBe(12);
    expect(a.captures).toBe(2);
    expect(a.color).toBe(teamColor('A'));
  });

  it('reads zero for a status that omits a side, and colors it from the palette', () => {
    const empty: MatchStatus = {
      timers: [],
      scores: [],
      pointsOwned: [],
      flagCaptures: [],
      payloads: [],
      result: null,
      overtime: false,
    };

    const sides = hudSidesFromStatus(empty, [{ side: 'C', pool: 7 }]);

    const c = sides.find((s) => s.side === 'C')!;
    expect(c.pool).toBe(7);
    expect(c.score).toBe(0);
    expect(c.captures).toBe(0);
    expect(c.color).toBe(teamColor('C'));
  });
});

describe('hudViewModel — which counters can lose the mission', () => {
  const view = (overrides: Partial<HudView>): HudView => ({
    timeRemaining: 84, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, ...overrides,
  });
  const rule = (id: string, conditions: Condition[], effects: Effect[]): Trigger => ({ id, when: 'everyTick', conditions, effects, once: true, enabled: true });
  const losesFor = (side: SideId) => (id: string, ...conditions: Condition[]): Trigger =>
    rule(id, conditions, [{ kind: 'declareVictory', side, reason: id }]);
  const rules = (objective: Effect & { kind: 'setObjective' }, triggers: Trigger[]): Ruleset =>
    ({ timers: [], triggers: [rule('o', [], [objective]), ...triggers] });

  it('marks a calm loss limit as able to lose the mission, and a goal counter as not', () => {
    const text = 'Get the wounded off the western edge';
    const ruleset = rules(
      { kind: 'setObjective', text, counter: { kind: 'evacuated', side: 'A', target: 14 }, also: [{ kind: 'lost', side: 'A', target: 5, label: 'lost' }] },
      [losesFor('B')('d', { kind: 'lostAtLeast', side: 'A', atLeast: 5, role: 'civilian' }), losesFor('A')('w', { kind: 'evacuatedAtLeast', side: 'A', atLeast: 14 })],
    );
    const model = hudViewModel(view({ ruleset, mission: { text, progress: { done: 3, target: 14 }, also: [{ done: 0, target: 5, label: 'lost' }] } }));
    expect(model.mission?.counters.map(c => [c.text, c.loses])).toEqual([['away 3 / 14', false], ['lost 0 / 5', true]]);
  });
});

// No objective strip. A counter the player must watch is drawn on the map,
// at the place it is about.
describe('hudViewModel — counters on the map', () => {
  const view = (overrides: Partial<HudView>): HudView => ({
    timeRemaining: 84, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, ...overrides,
  });
  const rule = (id: string, conditions: Condition[], effects: Effect[]): Trigger => ({ id, when: 'everyTick', conditions, effects, once: true, enabled: true });
  const text = 'Hold the quay and save the refugees';
  const objective: Effect & { kind: 'setObjective' } = {
    kind: 'setObjective', text,
    counter: { kind: 'lost', side: 'A', target: 4, role: 'civilian', label: 'lost', at: { regionId: 'mole' } },
    also: [
      { kind: 'inRegion', side: 'A', regionId: 'mark-east', target: 2, label: 'right ring' },
      { kind: 'nearEntity', side: 'A', entityId: 'tam', radius: 32, target: 2, label: 'by Tam' },
      { kind: 'pointsOwned', side: 'A', pointIds: ['gate'], label: 'gate' },
    ],
  };
  const ruleset: Ruleset = { timers: [], triggers: [rule('o', [], [objective]), rule('d', [{ kind: 'lostAtLeast', side: 'A', atLeast: 4, role: 'civilian' }], [{ kind: 'declareVictory', side: 'B' }])] };
  const mission = { text, progress: { done: 3, target: 4, label: 'lost' }, also: [{ done: 1, target: 2, label: 'right ring' }, { done: 2, target: 2, label: 'by Tam' }, { done: 0, target: 1, label: 'gate' }] };

  it('places each counter where it belongs: its authored place, its region or its unit', () => {
    const model = hudViewModel(view({ ruleset, mission }));
    expect(model.mapCounters).toEqual([
      { text: 'lost 3 / 4', level: 'danger', loses: true, at: { regionId: 'mole' } },
      { text: 'right ring 1 / 2', level: 'calm', loses: false, at: { regionId: 'mark-east' } },
      { text: 'by Tam 2 / 2', level: 'calm', loses: false, at: { entityId: 'tam' } },
    ]);
  });

  it('leaves a timer that has its own bar in the world to that bar', () => {
    const clock: Effect & { kind: 'setObjective' } = { kind: 'setObjective', text: 'Save the mill', counter: { kind: 'timer', timerId: 'mill-fire', label: 'burns', at: { regionId: 'mill' } } };
    const barred: Ruleset = { timers: [{ id: 'mill-fire', kind: 'clock', startTicks: 480 }], triggers: [rule('o', [], [clock])], hud: { regionTimerBars: [{ regionId: 'mill', timerId: 'mill-fire', label: 'Mill' }] } };
    expect(hudViewModel(view({ ruleset: barred, mission: { text: 'Save the mill', progress: { done: 2, target: 8, label: 'burns' } } })).mapCounters).toEqual([]);
  });

  it('leaves capture points to show their own owner, and draws nothing once the match is over', () => {
    expect(hudViewModel(view({ ruleset, mission })).mapCounters.some(c => c.text.startsWith('gate'))).toBe(false);
    expect(hudViewModel(view({ ruleset, mission, result: { winner: 'B', reason: 'd' } as never })).mapCounters).toEqual([]);
  });
});

// Show each side's progress to the 10,000 target, its rate, who wins
// first at current rates, and warn when either side is close.
describe('hudViewModel — control-score race', () => {
  const side = (s: SideId, score: number) => ({ side: s, color: teamColor(s), pool: 100, score, captures: 0 });
  const view = (a: number, b: number, rateA: number, rateB: number, overrides: Partial<HudView> = {}): HudView => ({
    timeRemaining: 300, sides: [side('A', a), side('B', b)], localTeam: 'A', result: null, disconnected: false, overtime: false,
    scoring: { target: 10_000, rates: [{ side: 'A', perSecond: rateA }, { side: 'B', perSecond: rateB }] },
    ...overrides,
  });

  it('shows each side’s score, share of the target and rate, even at zero', () => {
    const model = hudViewModel(view(4200, 0, 50, 0));
    expect(model.sides.map((s) => s.race)).toEqual([
      { score: '4,200', fraction: 0.42, rate: '+50/s' },
      { score: '0', fraction: 0, rate: null },
    ]);
    expect(model.race?.target).toBe('10,000');
  });

  it('names the side that reaches the target first at current rates, and when', () => {
    expect(hudViewModel(view(4000, 6000, 50, 50)).race?.eta).toMatchObject({ side: 'B', mine: false, clock: '1:20' });
    expect(hudViewModel(view(4000, 6000, 100, 0)).race?.eta).toMatchObject({ side: 'A', mine: true, clock: '1:00' });
  });

  it('counts down a solo hill hold and warns at 80 and 90 seconds', () => {
    const hill = (score: number) => hudViewModel(view(score, 0, 100, 0));
    expect(hill(0).sides[0]!.race?.rate).toBe('+100/s');
    expect(hill(0).race?.eta).toMatchObject({ mine: true, clock: '1:40' });
    expect(hill(7999).alerts).toEqual([]);
    expect(hill(8000).alerts).toMatchObject([{ level: 'warn', text: 'At this rate, you win in 0:20.' }]);
    expect(hill(9000).alerts).toMatchObject([{ level: 'danger', text: 'At this rate, you win in 0:10.' }]);
  });

  it('hides the estimate while no side scores', () => {
    expect(hudViewModel(view(4000, 6000, 0, 0)).race?.eta).toBeNull();
  });

  it('warns at 80% and 90%, the enemy as a threat and our own side as good news', () => {
    expect(hudViewModel(view(1000, 7900, 0, 50)).alerts).toEqual([]);
    expect(hudViewModel(view(1000, 8000, 0, 50)).alerts).toEqual([{ level: 'warn', text: 'At this rate, the enemy wins in 0:40.' }]);
    expect(hudViewModel(view(9000, 1000, 0, 50)).alerts).toEqual([{ level: 'danger', good: true, text: 'You need 1,000 more points.' }]);
  });

  it('reports a single remaining point when a side stops scoring', () => {
    expect(hudViewModel(view(0, 9999, 0, 0)).alerts[0]?.text).toBe('The enemy needs 1 more point.');
  });

  it('does not predict a win beyond the time limit', () => {
    const model = hudViewModel(view(9000, 9900, 50, 0, { timeRemaining: 10 }));
    expect(model.race?.eta).toBeNull();
    expect(model.alerts.some(a => a.text.includes('0:20'))).toBe(false);
  });

  it('has no race without a scoring rule, and withdraws it once the match ends', () => {
    expect(hudViewModel(view(0, 0, 0, 0, { scoring: undefined })).race).toBeNull();
    expect(hudViewModel(view(0, 0, 0, 0, { scoring: undefined })).sides[0]!.race).toBeNull();
    expect(hudViewModel(view(9500, 0, 50, 0, { result: { winner: 'A', reason: 'win-A' } })).race).toBeNull();
  });
});
