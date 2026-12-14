import { describe, expect, it } from 'vitest';

import { createCapturePoint, vec } from '../core/index';
import type { Condition, Effect, Entity, LossPool, ObjectiveCounter, Obstacle, Ruleset, Trigger, Vec2 } from '../core/index';
import { DEFAULT_DOT_RADIUS } from '../core/dot';
import { footprintBlocksPoint } from '../core/footprint';
import { bridgeWater } from '../render/bridge-water';
import { createMatchSimulation } from '../app/match';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario, listScenarios } from './catalogue';
import { scenarioMatchDefinition, validateScenario } from './scenario';
import type { Scenario } from './scenario';

const DT = 1 / 60;

function inPolygon(polygon: readonly Vec2[], p: Vec2): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

const BASE_ENTITIES: Entity[] = [
  { kind: 'spawnZone', id: 'spawn-A', pos: vec(30, 50), radius: 10, side: 'A' },
  { kind: 'spawnZone', id: 'spawn-B', pos: vec(170, 50), radius: 10, side: 'B' },
  { kind: 'region', id: 'goal', shape: 'circle', pos: vec(100, 50), radius: 10 },
  { kind: 'unit', id: 'vip', pos: vec(30, 60), side: 'A', role: 'civilian' },
];

function trigger(id: string, over: Partial<Trigger>): Trigger {
  return { id, when: 'everyTick', conditions: [], effects: [], once: true, enabled: true, ...over };
}

function scenario(ruleset: Ruleset, entities: Entity[] = BASE_ENTITIES): Scenario {
  return {
    id: 'test',
    name: 'Test',
    briefing: 'Test briefing.',
    timeLimit: 60,
    forces: { A: { armySize: 3, reinforcementPool: 0 }, B: { armySize: 5, reinforcementPool: 50 } },
    map: { version: 1, bounds: { width: 200, height: 100 }, symmetry: 'none', entities },
    ruleset,
  };
}

const WIN_AFTER_ONE_SECOND: Ruleset = {
  timers: [],
  triggers: [
    trigger('held', {
      conditions: [{ kind: 'timerElapsed', ticks: 60 }, { kind: 'entityAlive', entityId: 'vip' }],
      effects: [{ kind: 'declareVictory', side: 'A', reason: 'held' }],
    }),
  ],
};

describe('validateScenario', () => {
  it('accepts a scenario whose rules reference entities on its map', () => {
    expect(validateScenario(scenario(WIN_AFTER_ONE_SECOND))).toEqual({ ok: true });
  });

  it.each([
    ['a region', { kind: 'countInRegion', side: 'A', regionId: 'nowhere', atLeast: 1 }, 'nowhere'],
    ['a unit', { kind: 'entityDestroyed', entityId: 'ghost' }, 'ghost'],
    ['a capture point', { kind: 'pointOwnedBy', pointId: 'hill', side: 'B' }, 'hill'],
    ['a nested reference', { kind: 'not', child: { kind: 'entityInRegion', entityId: 'vip', regionId: 'moon' } }, 'moon'],
    ['a unit (the id names a region)', { kind: 'entityAlive', entityId: 'goal' }, 'goal'],
    ['a timer', { kind: 'roundTimerAtMost', timerId: 'hold', ticks: 60 }, 'hold'],
    ['a timer (the id names a region)', { kind: 'roundTimerAtMost', timerId: 'goal', ticks: 60 }, 'goal'],
    ['a watching unit', { kind: 'sideNearEntity', entityId: 'sentry', side: 'A', radius: 10 }, 'sentry'],
    ['a watching unit (the id names a region)', { kind: 'sideNearEntity', entityId: 'goal', side: 'A', radius: 10 }, 'goal'],
  ] as const)('rejects a rule that references a missing %s', (_label, condition, missing) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { conditions: [condition], effects: [{ kind: 'endMatch' }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(missing);
  });

  it.each([
    ['a casualty budget of zero', { kind: 'lostAtLeast', side: 'A', atLeast: 0, role: 'civilian' }],
    ['a fractional evacuation target', { kind: 'evacuatedAtLeast', side: 'A', atLeast: 2.5 }],
  ] as const)('rejects %s', (_label, condition) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { conditions: [condition], effects: [{ kind: 'endMatch' }] })],
    };

    expect(validateScenario(scenario(ruleset)).ok).toBe(false);
  });

  it('accepts a watch round a unit on its map', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('t', { conditions: [{ kind: 'sideNearEntity', entityId: 'vip', side: 'B', radius: 10 }], effects: [{ kind: 'endMatch' }] }),
      ],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it.each([
    ['of zero', { kind: 'sideNearEntity', entityId: 'vip', side: 'B', radius: 0 }],
    ['below zero (nested)', { kind: 'not', child: { kind: 'sideNearEntity', entityId: 'vip', side: 'B', radius: -4 } }],
    ['without end', { kind: 'sideNearEntity', entityId: 'vip', side: 'B', radius: Infinity }],
    ['that is not a number', { kind: 'sideNearEntity', entityId: 'vip', side: 'B', radius: NaN }],
  ] as const)('rejects a watch radius %s', (_label, condition) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { conditions: [condition], effects: [{ kind: 'endMatch' }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('radius');
  });

  it('rejects a rule that activates a trigger the scenario does not define', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { effects: [{ kind: 'activateTrigger', triggerId: 'phase-two' }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('phase-two');
  });

  it.each([
    ['spawns a wave into', { kind: 'spawnUnits', side: 'B', regionId: 'nowhere', count: 3 }],
    ['evacuates', { kind: 'evacuate', side: 'A', regionId: 'nowhere' }],
  ] as const)('rejects a rule that %s a region the map does not have', (_label, effect) => {
    const ruleset: Ruleset = { timers: [], triggers: [trigger('t', { effects: [effect] })] };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('nowhere');
  });

  it('rejects a rule that switches an obstacle the map does not have', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { effects: [{ kind: 'setObstacles', obstacleIds: ['no-such-bridge'], active: true }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('no-such-bridge');
  });

  it('rejects a rule that hands over a point the map does not have', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { effects: [{ kind: 'setOwner', pointId: 'no-such-point', side: 'B' }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('no-such-point');
  });

  it('rejects a rule that marks a region the map does not have', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('t', { effects: [{ kind: 'setMarked', regionIds: ['goal', 'no-such-marker'], marked: true }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('no-such-marker');
  });

  it.each([0, -2, 2.5])('rejects a wave of %s dots', (count) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'goal', count }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('wave');
  });

  it.each(['', '   '])('rejects an objective with no text (%j)', (text) => {
    const ruleset: Ruleset = { timers: [], triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text }] })] };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it.each([
    ['no lines', { kind: 'say', lines: [] }],
    ['a line with no text', { kind: 'say', lines: [{ speaker: 'maren', text: '  ' }] }],
    ['a speaker outside the portrait cast', { kind: 'say', lines: [{ speaker: 'nobody', text: 'Hello.' }] }],
    ['a target region the map does not have', { kind: 'say', lines: [{ speaker: 'maren', text: 'There.' }], order: true, target: { regionId: 'nowhere' } }],
    ['a target unit the map does not have', { kind: 'say', lines: [{ speaker: 'maren', text: 'Him.' }], order: true, target: { entityId: 'nobody' } }],
  ] as [string, Effect][])('rejects dialogue with %s', (_, effect) => {
    const result = validateScenario(scenario({ timers: [], triggers: [trigger('talk', { effects: [effect] })] }));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('talk');
  });

  it('accepts dialogue from the cast that points at things on the map', () => {
    const ruleset: Ruleset = { timers: [], triggers: [trigger('talk', { effects: [
      { kind: 'say', lines: [{ speaker: 'maren', text: 'Take them to the ring.' }], order: true, target: { regionId: 'goal' } },
      { kind: 'say', lines: [{ speaker: 'tam', text: 'Keep me close.' }], target: { entityId: 'vip' } },
    ] })] };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it.each([0, -1, 1.5])('rejects an objective counter with a target of %s', (target) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'evacuated', side: 'A', target } }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it.each([0, -1, 1.5])('rejects a further objective counter with a target of %s', (target) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', {
          effects: [
            {
              kind: 'setObjective',
              text: 'Go',
              counter: { kind: 'evacuated', side: 'A', target: 2 },
              also: [{ kind: 'evacuated', side: 'A', target, role: 'combatant' }],
            },
          ],
        }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it('rejects a further objective counter over a point the map does not have', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', {
          effects: [
            {
              kind: 'setObjective',
              text: 'Go',
              counter: { kind: 'evacuated', side: 'A', target: 2 },
              also: [{ kind: 'pointsOwned', side: 'A', pointIds: ['nowhere'] }],
            },
          ],
        }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('nowhere');
  });

  it('accepts a losses objective counter with a positive whole-number target', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'lost', side: 'wild', target: 3 } }] })],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it('accepts an evacuation or region counter with no target, a running tally', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', {
          effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'evacuated', side: 'A', label: 'away' }, also: [{ kind: 'inRegion', side: 'A', regionId: 'goal', label: 'home' }] }],
        }),
      ],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it('rejects a count of the player\u2019s own losses with no target, since a loss limit must show its limit', () => {
    const counter: ObjectiveCounter = { kind: 'lost', side: 'A', role: 'civilian' };
    const ruleset: Ruleset = { timers: [], triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter }] })] };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it('accepts a count of the enemy\u2019s losses with no target, a running tally', () => {
    const counter: ObjectiveCounter = { kind: 'lost', side: 'B', role: 'civilian', label: 'wagons' };
    const ruleset: Ruleset = { timers: [], triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter }] })] };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it.each([0, -1, 1.5])('rejects a losses objective counter with a target of %s', (target) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'lost', side: 'wild', target } }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it.each([
    ['an unknown point', ['nowhere']],
    ['an entity that is not a capture point', ['goal']],
  ])('rejects a points-owned objective counter naming %s', (_, pointIds) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'pointsOwned', side: 'A', pointIds } }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(pointIds[0]);
  });

  it('rejects a points-owned objective counter with no points to count', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'pointsOwned', side: 'A', pointIds: [] } }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('brief');
  });

  it('rejects a points-owned objective counter that lists a point twice', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', {
          effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'pointsOwned', side: 'A', pointIds: ['dump', 'dump'] } }],
        }),
      ],
    };
    const entities: Entity[] = [...BASE_ENTITIES, createCapturePoint({ id: 'dump', pos: vec(100, 20), radius: 5 })];

    const result = validateScenario(scenario(ruleset, entities));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('dump');
  });

  it('accepts a points-owned objective counter over capture points on its map', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', {
          effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'pointsOwned', side: 'A', pointIds: ['dump'] } }],
        }),
      ],
    };
    const entities: Entity[] = [...BASE_ENTITIES, createCapturePoint({ id: 'dump', pos: vec(100, 20), radius: 5 })];

    expect(validateScenario(scenario(ruleset, entities))).toEqual({ ok: true });
  });

  it('rejects a region objective counter over a region the map does not have', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'inRegion', side: 'A', regionId: 'nowhere', target: 2 } }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('nowhere');
  });

  it.each([0, -1, 1.5])('rejects a region objective counter with a target of %s', (target) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'inRegion', side: 'A', regionId: 'goal', target } }] })],
    };

    expect(validateScenario(scenario(ruleset)).ok).toBe(false);
  });

  it('accepts a region objective counter over a region on its map', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('brief', { effects: [{ kind: 'setObjective', text: 'Go', counter: { kind: 'inRegion', side: 'A', regionId: 'goal', target: 2 } }] })],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it('rejects a timer objective counter over a timer the ruleset does not declare', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'hold', kind: 'round', startTicks: 600 }],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Hold', counter: { kind: 'timer', timerId: 'hodl' } }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('hodl');
  });

  it('rejects a timer objective counter over a timer that is not a whole number of seconds', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'hold', kind: 'round', startTicks: 90 }],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Hold', counter: { kind: 'timer', timerId: 'hold' } }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('hold');
  });

  it('accepts a timer objective counter over a declared timer', () => {
    const ruleset: Ruleset = {
      timers: [{ id: 'hold', kind: 'round', startTicks: 600 }],
      triggers: [
        trigger('brief', { effects: [{ kind: 'setObjective', text: 'Hold', counter: { kind: 'timer', timerId: 'hold' } }] }),
      ],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  it('rejects a rule that emits an event no trigger listens for', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('t', { effects: [{ kind: 'emitEvent', event: 'reinforce' }] }),
        trigger('other', { when: { event: 'retreat' }, effects: [{ kind: 'endMatch' }] }),
      ],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('reinforce');
  });

  it('accepts an emitted event that a trigger listens for, and effects on a known region', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('emit', { effects: [{ kind: 'emitEvent', event: 'reinforce' }] }),
        trigger('listen', {
          when: { event: 'reinforce' },
          effects: [
            { kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 3 },
            { kind: 'evacuate', side: 'A', regionId: 'goal' },
          ],
        }),
      ],
    };

    expect(validateScenario(scenario(ruleset))).toEqual({ ok: true });
  });

  function routedWave(route: string[]): Ruleset {
    return {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 3, route }] })],
    };
  }

  it('accepts a wave routed through regions on its map', () => {
    const entities: Entity[] = [...BASE_ENTITIES, { kind: 'region', id: 'lane', shape: 'circle', pos: vec(60, 50), radius: 4 }];

    expect(validateScenario(scenario(routedWave(['lane', 'goal']), entities))).toEqual({ ok: true });
  });

  it.each([
    ['a region the map does not have', ['goal', 'nowhere'], 'nowhere'],
    ['an entity that is not a region', ['vip'], 'vip'],
  ])('rejects a wave routed through %s', (_label, route, bad) => {
    const result = validateScenario(scenario(routedWave(route)));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(bad);
  });

  it('rejects a wave with an empty route', () => {
    const result = validateScenario(scenario(routedWave([])));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/route/i);
  });

  function march(regionId: string, route: string[]): Ruleset {
    return { timers: [], triggers: [trigger('go', { effects: [{ kind: 'march', side: 'A', regionId, route }] })] };
  }

  it('accepts a march from a region along regions on its map', () => {
    expect(validateScenario(scenario(march('goal', ['goal'])))).toEqual({ ok: true });
  });

  it.each([
    ['from a region the map does not have', 'nowhere', ['goal'], 'nowhere'],
    ['along a region the map does not have', 'goal', ['goal', 'nowhere'], 'nowhere'],
  ])('rejects a march %s', (_label, from, route, bad) => {
    const result = validateScenario(scenario(march(from, route)));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain(bad);
  });

  it('rejects a march with an empty route', () => {
    const result = validateScenario(scenario(march('goal', [])));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/route/i);
  });

  it.each<[string, LossPool]>([
    ['no gap', { side: 'A', role: 'civilian', minGap: 0 }],
    ['a negative warning', { side: 'A', role: 'civilian', minGap: 2, warn: -1 }],
  ])('rejects a loss pool with %s', (_, pool) => {
    const result = validateScenario(scenario({ timers: [], triggers: [], lossPools: [pool] }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('loss pool');
  });

  it.each<[string, Partial<Extract<Effect, { kind: 'spawnUnits' }>>]>([
    ['a quarry for a wave that does not hunt', { quarry: 'civilian' }],
    ['a hunting wave that also digs in', { hunt: true, guard: 6 }],
    ['a wave that does not move at all', { speed: 0 }],
    ['a wave faster than a rider', { speed: 1.7 }],
  ])('rejects %s', (_, wave) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 3, ...wave }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('wave');
  });

  it.each<[string, Partial<Extract<Effect, { kind: 'spawnUnits' }>>, boolean]>([
    ['a routed wave that engages on the way', { route: ['goal'], engage: 10 }, true],
    ['a wave that engages on the way but has no way to go', { engage: 10 }, false],
    ['a routed wave that engages within no reach', { route: ['goal'], engage: 0 }, false],
    ['a hunting wave that also engages on the way', { route: ['goal'], hunt: true, engage: 10 }, false],
  ])('judges %s', (_, wave, ok) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 3, ...wave }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(ok);
    if (!ok) expect(!result.ok && result.reason).toMatch(/engage/i);
  });

  it.each<[string, Partial<Extract<Effect, { kind: 'spawnUnits' }>>, boolean]>([
    ['a routed wave that takes orders on the way', { route: ['goal'], free: true }, true],
    ['a free wave with no route to walk', { free: true }, false],
    ['a free wave that also hunts', { route: ['goal'], free: true, hunt: true }, false],
    ['a free wave that also digs in', { route: ['goal'], free: true, guard: 6 }, false],
    ['a free wave that also engages on the way', { route: ['goal'], free: true, engage: 10 }, false],
  ])('judges %s', (_, wave, ok) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'A', regionId: 'goal', count: 3, ...wave }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(ok);
    if (!ok) expect(!result.ok && result.reason).toMatch(/free/i);
  });

  it.each<[string, Partial<Extract<Effect, { kind: 'spawnUnits' }>>, boolean]>([
    ['soldiers who join the nearest party until ordered', { follow: true }, true],
    ['followers with a route of their own', { follow: true, route: ['goal'] }, false],
    ['followers who hunt', { follow: true, hunt: true }, false],
    ['followers who dig in', { follow: true, guard: 6 }, false],
    ['civilians who follow', { follow: true, role: 'civilian' }, false],
  ])('judges %s', (_, wave, ok) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'A', regionId: 'goal', count: 3, ...wave }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(ok);
    if (!ok) expect(!result.ok && result.reason).toMatch(/follow/i);
  });

  it.each<[string, string[], Entity[] | undefined, boolean]>([
    ['an authored civilian of ours who follows the nearest party', ['vip'], undefined, true],
    ['an escortee the map does not have', ['nobody'], undefined, false],
    ['a soldier as an escortee', ['guard'], [...BASE_ENTITIES, { kind: 'unit', id: 'guard', pos: vec(40, 60), side: 'A', role: 'combatant' }], false],
    ['an enemy civilian as an escortee', ['theirs'], [...BASE_ENTITIES, { kind: 'unit', id: 'theirs', pos: vec(160, 60), side: 'B', role: 'civilian' }], false],
    ['an escortee who walks a path of his own', ['walker'], [...BASE_ENTITIES, { kind: 'unit', id: 'walker', pos: vec(40, 60), side: 'A', role: 'civilian', path: [vec(90, 50)] }], false],
  ])('judges escort-following for %s', (_, escortFollow, entities, ok) => {
    const result = validateScenario({ ...scenario(WIN_AFTER_ONE_SECOND, entities), escortFollow });

    expect(result.ok).toBe(ok);
    if (!ok) expect(!result.ok && result.reason).toMatch(/escort/i);
  });

  it.each([
    ['an authored civilian of ours', 'vip', true],
    ['a unit the map does not have', 'nobody', false],
  ])('judges a trigger that has %s start keeping with the escort', (_, id, ok) => {
    const ruleset: Ruleset = { timers: [], triggers: [trigger('join', { effects: [{ kind: 'escortFollow', entityIds: [id] }] })] };

    expect(validateScenario(scenario(ruleset)).ok).toBe(ok);
  });

  it('rejects a free march that also digs in', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('go', { effects: [{ kind: 'march', side: 'A', regionId: 'goal', route: ['goal'], free: true, guard: 6 }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/free/i);
  });

  it.each<[string, Partial<Extract<Effect, { kind: 'spawnUnits' }>>, boolean]>([
    ['a wave of wounded civilians', { role: 'civilian', wounded: true }, true],
    ['a wave of wounded soldiers', { wounded: true }, false],
  ])('judges %s', (_, wave, ok) => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [trigger('wave', { effects: [{ kind: 'spawnUnits', side: 'A', regionId: 'goal', count: 3, ...wave }] })],
    };

    const result = validateScenario(scenario(ruleset));

    expect(result.ok).toBe(ok);
    if (!ok) expect(!result.ok && result.reason).toContain('wounded');
  });

  it('rejects a train timetabled on a timer the ruleset does not declare', () => {
    const base = scenario(WIN_AFTER_ONE_SECOND);
    const train = { kind: 'train' as const, points: [{ x: 0, y: 50 }, { x: 200, y: 50 }], timerId: 'line', firstSeconds: 2, everySeconds: 20, count: 2, travelSeconds: 10 };

    const result = validateScenario({ ...base, map: { ...base.map, presentation: { id: 'test', name: 'Test', description: '', scenery: [train] } } });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('line');
  });

  it.each(['spawn-A', 'spawn-B'])('rejects a map missing %s', (spawnId) => {
    const entities = BASE_ENTITIES.filter((e) => e.id !== spawnId);

    const result = validateScenario(scenario(WIN_AFTER_ONE_SECOND, entities));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/spawn/i);
  });

  it('rejects two triggers with the same id', () => {
    const [held] = WIN_AFTER_ONE_SECOND.triggers;
    const result = validateScenario(scenario({ timers: [], triggers: [held!, { ...held! }] }));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('held');
  });
});

describe('capture in the campaign', () => {
  /** Seconds for `count` of ours, alone on it, to take the enemy's point in a campaign mission; null if a minute is not enough. */
  function secondsToTake(count: number): number | null {
    const entities: Entity[] = [...BASE_ENTITIES, { ...createCapturePoint({ pos: vec(100, 50), radius: 10, owner: 'B' }), id: 'mill' }];
    const held: Ruleset = { timers: [], triggers: [trigger('taken', { conditions: [{ kind: 'pointOwnedBy', pointId: 'mill', side: 'A' }], effects: [{ kind: 'declareVictory', side: 'A', reason: 'taken' }] })] };
    const s = { ...scenario(held, entities), forces: { A: { armySize: 12, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 0 } } };
    const { sim } = createMatchSimulation(scenarioMatchDefinition(s, 1, 'easy'));
    const ours = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
    ours.forEach((d, i) => { d.pos = i < count ? vec(98 + (i % 4) * 1.5, 48 + Math.floor(i / 4) * 1.5) : vec(10, 10 + i); });
    let t = 0;
    while (sim.getMatchResult() === null && t < 60 * 60) {
      for (const d of ours) d.vel = vec(0, 0);
      sim.step(DT);
      t++;
    }
    return sim.getMatchResult() === null ? null : t / 60;
  }

  it('lets the player take a point, a crowd faster than one soldier', () => {
    const crowd = secondsToTake(12);
    const one = secondsToTake(1);

    expect(crowd).not.toBeNull();
    expect(one).not.toBeNull();
    expect(crowd!).toBeLessThan(one!);
  });
});

describe('guards in the campaign', () => {
  /** How far the guard dug in 12 east of the first one strays while a man of `foeSide` stands on the first one's ground. */
  function helperStray(guardSide: 'A' | 'B', over: Partial<Scenario> = {}): number {
    const foeSide = guardSide === 'A' ? 'B' : 'A';
    const entities: Entity[] = [
      ...BASE_ENTITIES,
      { kind: 'unit', id: 'g1', pos: vec(100, 50), side: guardSide, role: 'combatant', guard: 6 },
      { kind: 'unit', id: 'g2', pos: vec(112, 50), side: guardSide, role: 'combatant', guard: 6 },
      { kind: 'unit', id: 'intruder', pos: vec(101, 50), side: foeSide, role: 'combatant' },
    ];
    const s = { ...scenario(WIN_AFTER_ONE_SECOND, entities), forces: { A: { armySize: 0, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 0 } }, ...over };
    const { sim } = createMatchSimulation(scenarioMatchDefinition(s, 1, 'easy'));
    const helper = sim.dots.find((d) => d.side === guardSide && d.pos.x > 110)!;
    const post = { ...helper.pos };
    let furthest = 0;
    for (let t = 0; t < 60; t++) {
      sim.step(DT);
      furthest = Math.max(furthest, Math.hypot(helper.pos.x - post.x, helper.pos.y - post.y));
    }
    return furthest;
  }

  it('turns the enemy’s guards out to help one with a foe on its ground', () => {
    expect(helperStray('B')).toBeGreaterThan(3);
  });

  it('leaves the player’s own guards on their posts', () => {
    expect(helperStray('A')).toBeLessThan(0.01);
  });

  it('keeps the enemy’s guards each to its own post in a mission that holds them there', () => {
    expect(helperStray('B', { guardAlert: false })).toBeLessThan(0.01);
  });

  /** How near the enemy's guard dug in 30 from a lookout comes to it in 10 s while one of the player's men stands on it. */
  function nearestToLookout(over: Partial<Scenario> = {}): number {
    const lookout = vec(100, 80);
    const entities: Entity[] = [
      ...BASE_ENTITIES,
      { kind: 'region', id: 'lookout', shape: 'circle', pos: lookout, radius: 6, vantage: 60 },
      { kind: 'unit', id: 'g', pos: vec(130, 80), side: 'B', role: 'combatant', guard: 6 },
      { kind: 'unit', id: 'scout', pos: lookout, side: 'A', role: 'combatant' },
    ];
    const s = { ...scenario({ timers: [], triggers: [] }, entities), forces: { A: { armySize: 0, reinforcementPool: 0 }, B: { armySize: 0, reinforcementPool: 0 } }, ...over };
    const { sim } = createMatchSimulation(scenarioMatchDefinition(s, 1, 'easy'));
    const g = sim.dots.find((d) => d.side === 'B')!;
    let nearest = Infinity;
    for (let t = 0; t < 60 * 10; t++) {
      sim.step(DT);
      nearest = Math.min(nearest, Math.hypot(g.pos.x - lookout.x, g.pos.y - lookout.y));
    }
    return nearest;
  }

  it('sends the enemy’s guards round a lookout the player holds to take it back', () => {
    expect(nearestToLookout()).toBeLessThan(6);
  });

  it('leaves the enemy’s guards on their posts in a mission that holds them there', () => {
    expect(nearestToLookout({ guardCounter: false })).toBeGreaterThan(23);
  });
});

describe('scenarioMatchDefinition', () => {
  it('fields each side its authored force: a human player on A against an AI on B', () => {
    const def = scenarioMatchDefinition(scenario(WIN_AFTER_ONE_SECOND), 1, 'easy');
    const { sim } = createMatchSimulation(def);

    expect(def.participants.find((p) => p.side === 'A')).toMatchObject({ kind: 'human' });
    expect(def.participants.find((p) => p.side === 'B')).toMatchObject({ kind: 'ai', aiTier: 'easy' });
    // The authored civilian VIP is placed on top of A's army.
    expect(sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian')).toHaveLength(3);
    expect(sim.dots.filter((d) => d.side === 'B')).toHaveLength(5);
    expect(sim.getPool('A')).toBe(0);
    expect(sim.getPool('B')).toBe(50);
  });

  it('plays a mission by manoeuvre combat once it opts in: an ordered soldier is up to speed in a fraction of a second', () => {
    const speedAfterAQuarterSecond = (manoeuvre: boolean): number => {
      const def = scenarioMatchDefinition({ ...scenario({ timers: [], triggers: [] }), ...(manoeuvre ? { manoeuvre: true } : {}) }, 1, 'easy');
      const { sim } = createMatchSimulation(def);
      const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'easy' }));
      driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [vec(150, 50)] });
      for (let t = 0; t < 15; t++) driver.runFrame(sim, DT, 1);
      const ours = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
      return ours.reduce((sum, d) => sum + Math.hypot(d.vel.x, d.vel.y), 0) / ours.length;
    };

    expect(speedAfterAQuarterSecond(true)).toBeGreaterThan(speedAfterAQuarterSecond(false) * 1.5);
  });

  it('resolves the match through the scenario’s own rules', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario(WIN_AFTER_ONE_SECOND), 1, 'easy'));

    for (let i = 0; i < 120 && sim.getMatchResult() === null; i++) sim.step(DT);

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'held' });
  });
});

/**
 * Capture points no rule names that are kept because the enemy's AI plays for them: they are
 * its attack targets once its waves come off their routes, or anchor its respawn muster.
 * Taking them away changes how those missions play (their waves stand idle or lose their way).
 */
const AI_ANCHORS: Record<string, string[]> = {};

describe('scenario catalogue', () => {
  it('shows no capture point that does nothing: every one is named by the rules or played for by the enemy', () => {
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const rules = JSON.stringify(scenario.ruleset);
      const idle = scenario.map.entities.filter((e) => e.kind === 'capturePoint' && !rules.includes(`"${e.id}"`)).map((e) => e.id);
      expect(idle.filter((point) => !(AI_ANCHORS[id] ?? []).includes(point)), id).toEqual([]);
    }
  });

  // Playtest note: a lookout should be somewhere — Bracken's knoll had an eye and nothing on it. Every lookout
  // has a building drawn beside it: a hut (`cottage` scenery), or a tower, church, windmill, lighthouse or town house on the map.
  it('draws a building beside every lookout: a hut, a tower, a church or a town house', () => {
    const BUILDING = /tower|church|warehouse/;
    // Landmarks drawn in stone, named for what they are.
    const LANDMARK = /tower|windmill|lighthouse/;
    const bare: string[] = [];
    for (const { id } of listScenarios()) {
      const map = getScenario(id)!.map;
      const scenery = map.presentation?.scenery ?? [];
      for (const look of map.entities) {
        if (look.kind !== 'region' || look.vantage === undefined) continue;
        const reach = (look.shape === 'circle' ? look.radius : Math.max(look.width, look.height) / 2) + 22;
        const near = (p: Vec2) => Math.hypot(p.x - look.pos.x, p.y - look.pos.y) <= reach;
        const hut = scenery.some((sc) => sc.kind === 'cottage' && near(sc.pos));
        const building = map.entities.some((e) => e.kind === 'obstacle' && (BUILDING.test(e.appearance ?? '') || LANDMARK.test(e.id)) && near(e.pos));
        if (!hut && !building) bare.push(`${id} ${look.id}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('opens every gate a map leaves to be opened: some rule of its mission switches it off', () => {
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const opened = new Set(scenario.ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'setObstacles' && !e.active ? e.obstacleIds : []))));
      const gates = scenario.map.entities.filter((e) => e.kind === 'obstacle' && e.opens === true).map((e) => e.id);
      expect(gates.filter((gate) => !opened.has(gate)), id).toEqual([]);
    }
  });

  // "Any reinforcements that arrive should be in full control by the player. They can be default set to move to a
  // certain entry point, but they should not default to going after enemies." Marches of the player's soldiers are held
  // to the same rule: whatever moves them, they take orders on the way.
  it('puts every soldier of the player’s that a rule brings on or moves under the player’s orders: none hunts, digs in or walks deaf to orders', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      for (const t of getScenario(id)!.ruleset.triggers) {
        for (const e of t.effects) {
          if ((e.kind !== 'spawnUnits' && e.kind !== 'march') || e.side !== 'A' || e.role === 'civilian') continue;
          if (e.kind === 'spawnUnits' && e.hunt === true) problems.push(`${id} ${t.id}: hunts`);
          if (e.guard !== undefined) problems.push(`${id} ${t.id}: digs in`);
          if ((e.kind === 'march' || e.route !== undefined) && e.free !== true) problems.push(`${id} ${t.id}: deaf to orders on its way`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // A point on a map's default capture chain can be taken only once every point before it is the player's; one that
  // requires itself stands alone. A camp the relief opens must be taken by leading men onto it, whatever else has fallen.
  it('makes every point a rule opens to the player require only itself, so it can be taken whoever holds the rest of the field', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const opened = new Set(scenario.ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'setCapturable' && (e.sides === 'all' || e.sides.includes('A')) ? [e.pointId] : []))));
      for (const e of scenario.map.entities) {
        if (e.kind === 'capturePoint' && opened.has(e.id) && !(e.requires?.A ?? []).includes(e.id)) problems.push(`${id}: ${e.id}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('marks every place the player\'s units must get to to leave the field, so the way out can be seen', () => {
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 1, 'easy'));
      const ways = new Set(scenario.ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'evacuate' && e.side === 'A' ? [e.regionId] : []))));
      for (const way of ways) {
        const region = sim.regions.find((r) => r.id === way);
        expect(region?.marked, `${id}: ${way}`).toBe(true);
        expect(region?.owner, `${id}: ${way}`).toBe('A');
      }
    }
  });

  it('runs every bridged river on under its deck, drawing no water on ground a dot can stand on, and brings it back through a blown bridge', () => {
    let bridges = 0, blowable = 0;
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const obstacles = scenario.map.entities.filter((e): e is Obstacle => e.kind === 'obstacle');
      const wet = (x: number, y: number, closedBy?: string) => obstacles.some((o) => o.appearance === 'water'
        && (!o.inactive || o.id === closedBy) && footprintBlocksPoint(o.footprint, o.pos, x, y, DEFAULT_DOT_RADIUS));
      for (const bridge of scenario.map.presentation?.scenery ?? []) {
        if (bridge.kind !== 'bridge') continue;
        const where = `${id}: the bridge at ${bridge.pos.x},${bridge.pos.y}`;
        const under = bridgeWater(bridge, obstacles);
        bridges++;
        if (bridge.closedBy !== undefined) blowable++;
        if (!under) { problems.push(`${where}: no river under it`); continue; }
        const ax = Math.cos(bridge.angle ?? 0), ay = Math.sin(bridge.angle ?? 0);
        const at = (u: number, v: number) => ({ x: bridge.pos.x + ax * u - ay * v, y: bridge.pos.y + ay * u + ax * v });
        for (let v = -bridge.height / 2 + 0.5; v < bridge.height / 2; v += 0.5) {
          if (!inPolygon(under, at(0, v))) { problems.push(`${where}: the river stops under the deck`); break; }
        }
        const xs = under.map((p) => p.x), ys = under.map((p) => p.y);
        const dry: string[] = [];
        for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.5) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 0.5) {
          if (!inPolygon(under, { x, y })) continue;
          const u = (x - bridge.pos.x) * ax + (y - bridge.pos.y) * ay, v = -(x - bridge.pos.x) * ay + (y - bridge.pos.y) * ax;
          const onDeck = Math.abs(u) <= bridge.width / 2 && Math.abs(v) <= bridge.height / 2;
          // An intact deck is the ground over its own gap; once a span closes it, the gap must be water too.
          if (onDeck && bridge.closedBy === undefined) continue;
          if (!wet(x, y, onDeck ? bridge.closedBy : undefined)) dry.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        }
        if (dry.length > 0) problems.push(`${where}: ${dry.length} dry points drawn as water, e.g. ${dry.slice(0, 3).join(' ')}`);
      }
    }
    expect(problems).toEqual([]);
    expect(bridges).toBeGreaterThan(0);
    expect(blowable).toBeGreaterThan(0);
  });

  it('plays every campaign mission by manoeuvre combat, each retuned for it', () => {
    const classic = listScenarios().filter(({ id }) => scenarioMatchDefinition(getScenario(id)!, 1, 'medium').tuning.manoeuvre !== true);
    expect(classic.map((s) => s.id)).toEqual([]);
  });

  it('ships only valid scenarios, each with a briefing', () => {
    const listed = listScenarios();

    expect(new Set(listed.map((s) => s.id)).size).toBe(listed.length);
    for (const entry of listed) {
      expect(entry.briefing.length).toBeGreaterThan(0);
      expect(validateScenario(getScenario(entry.id)!)).toEqual({ ok: true });
    }
  });

  it('keeps every briefing short and free of exact times \u2014 the HUD clock and objective line carry the timings', () => {
    const timed = /\d+[\s-]*(?:s|secs?|seconds?|mins?|minutes?)\b|\b\d+:\d\d\b|\b(?:at|after|until|in|within)\s+\d+\b/i;
    const problems: string[] = [];
    for (const { id, briefing } of listScenarios()) {
      const time = briefing.match(timed);
      if (time) problems.push(`${id} names a time: "${time[0]}"`);
      const words = briefing.trim().split(/\s+/).length;
      if (words > 90) problems.push(`${id} runs to ${words} words`);
    }
    expect(problems).toEqual([]);
  });

  // The objective line says what is to be done and what is at stake, not how or where: the field is left to find out.
  // The Hunt is the controls lesson, and teaches each gesture step by step.
  const LESSON = 'hunt';
  const wordCount = (text: string): number => text.trim().split(/\s+/).length;

  it('opens every mission with the goal alone, in a line of at most 12 words', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      if (id === LESSON) continue;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
      sim.step(1 / 60);
      const opening = sim.getMatchStatus().objective?.text ?? '';
      if (wordCount(opening) > 12) problems.push(`${id} opens with ${wordCount(opening)} words: "${opening}"`);
    }
    expect(problems).toEqual([]);
  });

  it('keeps every objective line to at most 20 words', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      if (id === LESSON) continue;
      for (const t of getScenario(id)!.ruleset.triggers) {
        for (const e of t.effects) if (e.kind === 'setObjective' && wordCount(e.text) > 20) problems.push(`${id}: "${e.text}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  const sayEffects = (id: string): { trigger: string; effects: Effect[]; say: Extract<Effect, { kind: 'say' }> }[] =>
    getScenario(id)!.ruleset.triggers.flatMap(t => t.effects.flatMap(e => (e.kind === 'say' ? [{ trigger: t.id, effects: t.effects, say: e }] : [])));

  it('keeps every spoken line to at most 20 words and every order to one to three lines', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      for (const { trigger: t, say } of sayEffects(id)) {
        for (const line of say.lines) if (wordCount(line.text) > 20) problems.push(`${id} ${t}: "${line.text}"`);
        if (say.order === true && say.lines.length > 3) problems.push(`${id} ${t}: an order of ${say.lines.length} lines`);
      }
    }
    expect(problems).toEqual([]);
  });

  // Every mission opens with a character telling the player what to do, paused, with the place ringed.
  it('opens every mission with a pausing spoken order that rings a target', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
      sim.step(1 / 60);
      const opening = sim.getDialogue()[0];
      if (opening === undefined || opening.order !== true || opening.pause !== true || opening.target === undefined) problems.push(id);
    }
    expect(problems).toEqual([]);
  });

  // Pause only for the objectives the player must know, all stated at the start.
  // The Hunt's scripted lessons are the one exception.
  it('pauses only for the opening order, outside the Hunt', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      if (id === 'hunt') continue;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
      sim.step(1 / 60);
      const opening = new Set(sim.getDialogue().map(e => e.lines.map(l => l.text).join('|')));
      for (const { trigger: t, say } of sayEffects(id)) {
        if (say.pause === true && !opening.has(say.lines.map(l => l.text).join('|'))) problems.push(`${id} ${t}: "${say.lines[0]!.text}"`);
      }
    }
    expect(problems).toEqual([]);
  });

  // There is no objective strip: every counter must have a place on the map,
  // authored (`at`) or its own region or unit. Capture points show their owner themselves, and a
  // timer with its own bar in the world (`regionTimerBars`) is drawn there.
  it('gives every objective counter a place on the map', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const { ruleset } = getScenario(id)!;
      const barred = new Set((ruleset.hud?.regionTimerBars ?? []).map(b => b.timerId));
      for (const t of ruleset.triggers) for (const e of t.effects) {
        if (e.kind !== 'setObjective') continue;
        for (const c of [e.counter, ...(e.also ?? [])]) {
          if (c === undefined || c.at !== undefined || c.kind === 'pointsOwned' || c.kind === 'inRegion' || c.kind === 'nearEntity') continue;
          if (c.kind === 'timer' && barred.has(c.timerId)) continue;
          problems.push(`${id} ${t.id}: ${c.kind} '${c.label ?? ''}'`);
        }
      }
    }
    expect([...new Set(problems)]).toEqual([]);
  });

  // After an order is read and play resumes, the strip still says what to do.
  it('gives every order an objective line set alongside it', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      for (const { trigger: t, effects, say } of sayEffects(id)) {
        if (say.order === true && !effects.some(e => e.kind === 'setObjective')) problems.push(`${id} ${t}`);
      }
    }
    expect(problems).toEqual([]);
  });

  // A clause whose subject is the enemy, followed by the way it comes ("they are coming down Wolfpit ride",
  // "a column is out of their camp", "raiders are massing at the shallows"). What it is making for may be named.
  const ENEMY_ROUTE =
    /\b(?:[Tt]hey|[Tt]heir [\w’' ]+? (?:is|are)|[Rr]aiders|[Rr]iders|[Hh]orse|[Cc]olumns?|[Aa] company|[Cc]ompanies are|[Ee]nemy|[Hh]ost|[Bb]oats|[Pp]atrols?|[Rr]ams?|[Rr]eserve|[Aa]xemen|\d+ more are)\b.*?(?:\b(?:by|down|up|over|through|along|round|from|in at|in behind)\s+(?:on\s+)?(?:the|their|our|every|[A-Z])|\b(?:is|are|coming) out of|\bmassing (?:on|at)|\bdig in at)/;
  const routeClauses = (text: string): string[] => text.split(/[\u2014.;:]/).filter((clause) => ENEMY_ROUTE.test(clause));

  it('never says in a briefing, objective line or spoken line where the enemy comes in or which way it goes', () => {
    const problems: string[] = [];
    for (const { id, briefing } of listScenarios()) {
      for (const clause of routeClauses(briefing)) problems.push(`${id} briefing: "${clause.trim()}"`);
      for (const t of getScenario(id)!.ruleset.triggers) {
        for (const e of t.effects) {
          const texts = e.kind === 'setObjective' ? [e.text] : e.kind === 'say' ? e.lines.map(l => l.text) : [];
          for (const text of texts) if (routeClauses(text).length > 0) problems.push(`${id} ${t.id}: "${text}"`);
        }
      }
    }
    expect([...new Set(problems)]).toEqual([]);
  });

  it('scales the enemy\u2019s scripted waves with the AI tier — fewer on easy, more on hard — and never the player\u2019s', () => {
    const ruleset: Ruleset = {
      timers: [],
      triggers: [
        trigger('waves', {
          effects: [
            { kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 10 },
            { kind: 'spawnUnits', side: 'B', regionId: 'goal', count: 1 },
            { kind: 'spawnUnits', side: 'A', regionId: 'goal', count: 10 },
          ],
        }),
      ],
    };
    const counts = (tier: 'easy' | 'medium' | 'hard') =>
      scenarioMatchDefinition(scenario(ruleset), 1, tier).ruleset!.triggers[0]!.effects.map((e) => (e.kind === 'spawnUnits' ? e.count : 0));

    const [easy, medium, hard] = [counts('easy'), counts('medium'), counts('hard')];
    expect(easy[0]!).toBeLessThan(medium[0]!);
    expect(medium[0]!).toBeLessThan(hard[0]!);
    for (const tier of [easy, medium, hard]) {
      expect(tier[1]!).toBeGreaterThanOrEqual(1);
      expect(tier[2]).toBe(10);
    }
  });

  // No secret losses: a mission is never lost because some share of the player's soldiers fell. Only losing every one of
  // them ends it on numbers alone; civilians in the player's charge are the stake of their own missions.
  it('loses no mission on how many of the player’s soldiers have fallen, short of every one of them', () => {
    // Each loss on the player's fallen (a `lostAtLeast` not under a `not`), with how many it counts from: the soldiers, or
    // everyone when it counts civilians too. Losses reached through events or other triggers are not followed.
    const fallen = (c: Condition): { atLeast: number; everyone: boolean }[] => {
      if (c.kind === 'lostAtLeast' && c.side === 'A' && c.role !== 'civilian') return [{ atLeast: c.atLeast, everyone: c.role === undefined }];
      if (c.kind === 'and' || c.kind === 'or') return c.children.flatMap(fallen);
      return [];
    };
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
      sim.step(1 / 60);
      const ours = sim.dots.filter((d) => d.side === 'A');
      const soldiers = ours.filter((d) => d.role !== 'civilian').length;
      for (const t of getScenario(id)!.ruleset.triggers) {
        if (!t.effects.some((e) => e.kind === 'declareVictory' && e.side === 'B')) continue;
        for (const { atLeast, everyone } of t.conditions.flatMap(fallen)) {
          const whole = everyone ? ours.length : soldiers;
          if (atLeast < whole) problems.push(`${id} '${t.id}' is lost with ${atLeast} of ${whole} fallen`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // A win is the plain objective (everyone still standing home, the point taken), never a hidden number to reach: a count
  // that matters is a loss limit shown on the line. Missions not yet reworked to that rule are listed until they are.
  const COUNTED_WINS_PENDING = new Set<string>();
  const countedWinParts = (c: Condition, side: string): string[] => {
    switch (c.kind) {
      case 'and':
      case 'or':
        return c.children.flatMap((child) => countedWinParts(child, side));
      case 'not':
        return [];
      case 'evacuatedAtLeast':
        return c.side === side && c.atLeast > 1 ? [`${c.atLeast} got away`] : [];
      case 'countInRegion':
        return c.side === side && c.atLeast > 1 ? [`${c.atLeast} in ${c.regionId}`] : [];
      case 'lostAtLeast':
        return c.side !== side && c.atLeast > 1 ? [`${c.atLeast} of ${c.side} lost`] : [];
      default:
        return [];
    }
  };
  const tooFewOut = (c: Condition, side: string): string[] => {
    switch (c.kind) {
      case 'and':
      case 'or':
        return c.children.flatMap((child) => tooFewOut(child, side));
      case 'not':
        return c.child.kind === 'evacuatedAtLeast' && c.child.side === side && c.child.atLeast > 1 ? [`fewer than ${c.child.atLeast} got away`] : [];
      default:
        return [];
    }
  };

  it('wins no mission on a number to reach, and loses none on too few getting out', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      if (COUNTED_WINS_PENDING.has(id)) continue;
      for (const t of getScenario(id)!.ruleset.triggers) {
        for (const e of t.effects) {
          if (e.kind !== 'declareVictory') continue;
          const parts = e.side === 'A' ? t.conditions.flatMap((c) => countedWinParts(c, 'A')) : t.conditions.flatMap((c) => tooFewOut(c, 'A'));
          for (const part of parts) problems.push(`${id} ${t.id}: ${part}`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // No secret losses: whatever ends a mission against the player can be seen coming — on the HUD clock, on a counter
  // the objective line carries, or on ground drawn for the player (a marked region, or one under a capture point, which
  // is always drawn). The soldiers' own fallen are the test above. A counter is looked for on any of the mission's lines,
  // not on the line shown while the loss can fire: the missions' own tests follow their lines through play.
  it('loses no mission on a rule the player cannot see: deadlines on a clock, limits on a counter, breaches on drawn ground', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 1, 'medium'));
      const counters = scenario.ruleset.triggers.flatMap((t) =>
        t.effects.flatMap((e) => (e.kind === 'setObjective' ? [...(e.counter === undefined ? [] : [e.counter]), ...(e.also ?? [])] : [])),
      );
      const counted = (c: Condition): boolean => {
        if (c.kind === 'roundTimerExpired' || c.kind === 'roundTimerAtMost') return counters.some((k) => k.kind === 'timer' && k.timerId === c.timerId);
        if (c.kind === 'lostAtLeast') return counters.some((k) => k.kind === 'lost' && k.side === c.side && k.role === c.role && k.target === c.atLeast);
        if (c.kind === 'evacuatedAtLeast') return counters.some((k) => k.kind === 'evacuated' && k.side === c.side && k.role === c.role && k.target === c.atLeast);
        return true;
      };
      const drawn = (regionId: string): boolean => {
        const region = sim.regions.find((r) => r.id === regionId);
        if (region === undefined) return false;
        const markedLater = scenario.ruleset.triggers.some((t) => t.effects.some((e) => e.kind === 'setMarked' && e.marked && e.regionIds.includes(regionId)));
        return region.marked === true || markedLater || scenario.map.entities.some((e) => e.kind === 'capturePoint' && Math.hypot(e.pos.x - region.pos.x, e.pos.y - region.pos.y) <= e.radius);
      };
      // Every condition a loss waits on, short of those under a `not` (which hold it back rather than bring it on).
      const leaves = (c: Condition): Condition[] => (c.kind === 'and' || c.kind === 'or' ? c.children.flatMap(leaves) : c.kind === 'not' ? [] : [c]);
      for (const t of scenario.ruleset.triggers) {
        if (!t.effects.some((e) => e.kind === 'declareVictory' && e.side === 'B')) continue;
        for (const c of t.conditions.flatMap(leaves)) {
          const where = `${id} '${t.id}'`;
          if (c.kind === 'timerElapsed' && c.ticks !== scenario.timeLimit * 60) problems.push(`${where} falls at ${c.ticks / 60} s, off the ${scenario.timeLimit} s clock`);
          if (c.kind === 'lostAtLeast' && c.side === 'A' && c.role === 'civilian' && !counted(c)) problems.push(`${where} is lost with ${c.atLeast} fallen, on no counter`);
          if (c.kind === 'evacuatedAtLeast' && c.side === 'B' && !counted(c)) problems.push(`${where} is lost with ${c.atLeast} of theirs away, on no counter`);
          if ((c.kind === 'roundTimerExpired' || c.kind === 'roundTimerAtMost') && !counted(c)) problems.push(`${where} waits on timer '${c.timerId}', on no counter`);
          if (c.kind === 'countInRegion' && c.side === 'B' && !drawn(c.regionId)) problems.push(`${where} counts theirs in '${c.regionId}', ground not drawn`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // A loss limit warns only when the HUD can read it as a countdown: the objective on show carries the counter, and an
  // armed rule the HUD understands loses the mission when it runs out. Each counter is set one short of its limit.
  it('warns before every counted loss: a loss counter one short of its limit raises an alarm on the HUD', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      const { ruleset } = getScenario(id)!;
      const deep = (c: Condition): Condition[] => (c.kind === 'and' || c.kind === 'or' ? c.children.flatMap(deep) : c.kind === 'not' ? [] : [c]);
      const losses = ruleset.triggers.filter((t) => t.effects.some((e) => e.kind === 'declareVictory' && e.side === 'B')).flatMap((t) => t.conditions.flatMap(deep));
      const seconds = (timerId: string): number | undefined => {
        const timer = ruleset.timers.find((t) => t.id === timerId);
        return timer === undefined ? undefined : timer.startTicks / 60;
      };
      const limit = (k: ObjectiveCounter): number | undefined => {
        if (k.kind === 'lost' && k.side === 'A' && losses.some((c) => c.kind === 'lostAtLeast' && c.side === 'A' && c.role === k.role && c.atLeast === k.target)) return k.target;
        if (k.kind === 'timer' && losses.some((c) => c.kind === 'roundTimerExpired' && c.timerId === k.timerId)) return seconds(k.timerId);
        return undefined;
      };
      for (const t of ruleset.triggers) {
        for (const e of t.effects) {
          if (e.kind !== 'setObjective') continue;
          const counters = [...(e.counter === undefined ? [] : [e.counter]), ...(e.also ?? [])];
          counters.forEach((k, i) => {
            const target = limit(k);
            if (target === undefined) return;
            const shown = counters.map((other, j) => ({ done: j === i ? target - 1 : 0, ...(other.kind === 'lost' && other.target !== undefined ? { target: other.target } : {}), ...(j === i ? { target } : {}) }));
            const { alerts } = hudViewModel({
              timeRemaining: 60, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, ruleset, armed: () => true,
              mission: { text: e.text, progress: shown[0] ?? null, also: shown.slice(1) },
            });
            if (alerts.length === 0) problems.push(`${id} '${t.id}': "${e.text}" counter ${i} at ${target - 1} / ${target} raises no alarm`);
          });
        }
      }
    }
    expect(problems).toEqual([]);
  });

  // Places a line names together rather than one by one.
  const STAKE_WORDS: Record<string, string> = {};

  it('names on its opening line every place whose fall loses the mission from the start', () => {
    const problems: string[] = [];
    const held = (c: Condition): string[] =>
      c.kind === 'pointOwnedBy' && c.side === 'B' ? [c.pointId] : c.kind === 'and' || c.kind === 'or' ? c.children.flatMap(held) : [];
    for (const { id } of listScenarios()) {
      const scenario = getScenario(id)!;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 1, 'medium'));
      sim.step(1 / 60);
      const opening = sim.getMatchStatus().objective?.text ?? '';
      for (const t of scenario.ruleset.triggers) {
        if (t.enabled === false || !t.effects.some((e) => e.kind === 'declareVictory' && e.side === 'B')) continue;
        for (const point of t.conditions.flatMap(held)) {
          if (!new RegExp(STAKE_WORDS[`${id}/${point}`] ?? point.replace(/-/g, ' '), 'i').test(opening)) problems.push(`${id} '${t.id}' is lost with '${point}' theirs, unnamed in "${opening}"`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

it.each([-1, 0, Infinity])('rejects a reserve hold that cannot expire truthfully: %s', seconds => {
  const data: Ruleset={timers:[],triggers:[trigger('reserve',{effects:[{kind:'spawnUnits',side:'A',regionId:'goal',count:2,route:['goal'],free:true,holdSeconds:seconds}]})]};
  expect(validateScenario(scenario(data)).ok).toBe(false);
});
