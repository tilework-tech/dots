import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from './match';
import { cloneMatchDefinition, DEFAULT_TUNING, linearCpMatchDefinition, MATCH_DEFINITION_VERSION } from '../core/matchdef';
import type { MatchDefinition } from '../core/matchdef';
import type { Tuning } from '../core/matchdef';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { createDot, RIDER_SPEED } from '../core/dot';
import type { Simulation } from '../core/simulation';
import { applyMoveOrder } from '../input/order';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import type { LogEvent } from '../logging/events';
import { parseReplay } from '../replay/parse';
import { runReplay } from '../replay/engine';

const DT = 1 / 60;
function physicsDefinition(mapped: boolean, tuning: Partial<Tuning> = {}): MatchDefinition {
  const def = linearCpMatchDefinition({ seed: 7, tuning: { ...DEFAULT_TUNING, armySize: 0, reinforcementPool: 0, ...tuning }, participants: [] });
  if (mapped) def.map = { version: 1, bounds: { width: 220, height: 200 }, symmetry: 'none', entities: [] };
  return def;
}
function advance(sim: Simulation, seconds: number): void {
  for (let i = 0; i < seconds * 60; i++) sim.step(DT);
}
function addWounded(sim: Simulation): void {
  const pos = sim.capturePoints[0]?.pos ?? { x: 30, y: 30 };
  sim.addDot(createDot({ id: 1, side: 'A', pos, hp: 1, maxHp: 7 }));
}

describe('snapshotted movement pace', () => {
  it.each([
    ['skirmish', undefined, 10],
    ['campaign', 15, 15],
  ] as const)('replays old and new %s marches at their recorded speeds', (mode, recorded, oldSpeed) => {
    const def = mode === 'campaign'
      ? scenarioMatchDefinition(getScenario('hunt')!, 7, 'medium')
      : linearCpMatchDefinition({ seed: 7 });
    // Give each unit a clear lane and measure a second at cruising speed after acceleration.
    def.participants = [];
    def.ruleset = { timers: [], triggers: [] };
    const shares = [1, RIDER_SPEED, 0.6];
    def.map = { version: 1, bounds: { width: 220, height: 160 }, symmetry: 'none',
      entities: shares.map((speed, i) => ({
        kind: 'unit', id: String(i), side: 'A', role: i === 2 ? 'civilian' : 'combatant',
        speed, pos: { x: 30, y: 30 + 40 * i }, path: [{ x: 180, y: 30 + 40 * i }],
      })),
    };
    const legacy = cloneMatchDefinition(def);
    if (recorded === undefined) delete legacy.tuning.maxSpeed;
    else legacy.tuning.maxSpeed = recorded;
    for (const [matchDef, speed] of [[legacy, oldSpeed], [def, oldSpeed * 1.1]] as const) {
      const events: LogEvent[] = [];
      new MatchLogger(event => events.push(event)).runStart({
        runId: 'march', mode: 'solo', difficulty: 'medium', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef,
      });
      const replay = parseReplay(serializeEvents(events));
      const start = runReplay(replay, { maxTicks: 60 }).sim;
      const end = runReplay(replay, { maxTicks: 120 }).sim;
      shares.forEach((share, i) => expect(end.dots[i]!.pos.x - start.dots[i]!.pos.x).toBeCloseTo(speed * share, 8));
    }
  });

  it('uses a map definition’s speed while an absent setting retains the ordinary march', () => {
    const fast: MatchDefinition = {
      version: MATCH_DEFINITION_VERSION, seed: 3, modeId: 'mission', sides: [{ id: 'A', color: 'blue' }, { id: 'B', color: 'red' }], participants: [],
      tuning: { ...DEFAULT_TUNING, reinforcementPool: 0, armySize: 0, manoeuvre: true, maxSpeed: 18 },
      map: { version: 1, bounds: { width: 220, height: 200 }, symmetry: 'none', entities: [
        { kind: 'unit', id: 'soldier', side: 'A', role: 'combatant', pos: { x: 110, y: 100 }, path: [{ x: 15, y: 100 }] },
      ] },
    };
    const legacy = cloneMatchDefinition(fast);
    delete legacy.tuning.maxSpeed;
    const a = createMatchSimulation(fast).sim;
    const b = createMatchSimulation(legacy).sim;
    for (let t = 0; t < 120; t++) { a.step(1 / 60); b.step(1 / 60); }
    expect(a.dots[0]!.pos.x).toBeLessThan(b.dots[0]!.pos.x - 10);
    expect(b.dots[0]!.pos.x).toBeGreaterThan(88);
  });

  it('forwards explicit pace through the legacy map-less definition path too', () => {
    const fast = linearCpMatchDefinition({ seed: 7, tuning: { ...DEFAULT_TUNING, reinforcementPool: 0, armySize: 1, maxSpeed: 18 },
      participants: [{ id: 'A', side: 'A', kind: 'human' }] });
    const legacy = cloneMatchDefinition(fast);
    delete legacy.tuning.maxSpeed;
    const a = createMatchSimulation(fast).sim;
    const b = createMatchSimulation(legacy).sim;
    const start = { ...a.dots[0]!.pos };
    for (const sim of [a, b]) applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [{ x: start.x + 100, y: start.y }] }, sim.navGrid);
    for (let t = 0; t < 120; t++) { a.step(1 / 60); b.step(1 / 60); }
    expect(Math.hypot(a.dots[0]!.pos.x - start.x, a.dots[0]!.pos.y - start.y)).toBeGreaterThan(Math.hypot(b.dots[0]!.pos.x - start.x, b.dots[0]!.pos.y - start.y) + 10);
  });

  it.each([true, false])('keeps absent speed bit-identical to explicit speed10 (map=%s)', mapped => {
    const legacy = physicsDefinition(mapped);
    const explicit = cloneMatchDefinition(legacy);
    explicit.tuning.maxSpeed = 10;
    const a = createMatchSimulation(legacy).sim;
    const b = createMatchSimulation(explicit).sim;
    for (const sim of [a, b]) sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 30, y: 30 }, target: { x: 130, y: 30 } }));
    advance(a, 10); advance(b, 10);
    expect(a.dots).toEqual(b.dots);
    expect(a.capturePoints).toEqual(b.capturePoints);
    expect(a.getMatchResult()).toEqual(b.getMatchResult());
  });
});

describe.each([true, false])('snapshotted combat physics (map=%s)', mapped => {
  it('moves wounded units at the explicit share of the snapshotted march speed', () => {
    const tuned = createMatchSimulation(physicsDefinition(mapped, { maxSpeed: 15, woundedPace: 0.6 })).sim;
    const ordinary = createMatchSimulation(physicsDefinition(mapped, { maxSpeed: 15 })).sim;
    const start = tuned.capturePoints[0]?.pos ?? { x: 30, y: 30 };
    for (const sim of [tuned, ordinary]) sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', wounded: true, pos: start, target: { x: start.x + 100, y: start.y } }));
    advance(tuned, 1); advance(ordinary, 1);
    expect(tuned.dots[0]!.pos.x).toBeGreaterThan(ordinary.dots[0]!.pos.x + 1.1);
  });

  it('keeps an absent wounded pace bit-identical to the historical half-speed movement', () => {
    const legacy = createMatchSimulation(physicsDefinition(mapped)).sim;
    const explicit = createMatchSimulation(physicsDefinition(mapped, { woundedPace: 0.5 })).sim;
    for (const sim of [legacy, explicit]) sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', wounded: true, pos: { x: 30, y: 30 }, target: { x: 130, y: 30 } }));
    advance(legacy, 10); advance(explicit, 10);
    expect(legacy.dots).toEqual(explicit.dots);
    expect(legacy.capturePoints).toEqual(explicit.capturePoints);
  });

  it('regenerates at the explicit rate once the configured delay has elapsed', () => {
    const tuned = createMatchSimulation(physicsDefinition(mapped, { regenPerSecond: 0.15, regenDelay: 0 })).sim;
    const ordinary = createMatchSimulation(physicsDefinition(mapped, { regenDelay: 0 })).sim;
    addWounded(tuned); addWounded(ordinary);
    advance(tuned, 2); advance(ordinary, 2);
    expect(tuned.dots[0]!.hp).toBeCloseTo(1.3, 5);
    expect(ordinary.dots[0]!.hp).toBeCloseTo(2, 5);
  });

  it('retains damage during the longer recovery delay', () => {
    const tuned = createMatchSimulation(physicsDefinition(mapped, { regenDelay: 10 })).sim;
    const ordinary = createMatchSimulation(physicsDefinition(mapped)).sim;
    addWounded(tuned); addWounded(ordinary);
    advance(tuned, 6); advance(ordinary, 6);
    expect(tuned.dots[0]!.hp).toBe(1);
    expect(ordinary.dots[0]!.hp).toBeGreaterThan(1.9);
    advance(tuned, 5);
    expect(tuned.dots[0]!.hp).toBeGreaterThan(1.4);
  });

  it('applies explicit contact damage instead of the historical damage rate', () => {
    const tuned = createMatchSimulation(physicsDefinition(mapped, { attackDamagePerSecond: 5 })).sim;
    const ordinary = createMatchSimulation(physicsDefinition(mapped)).sim;
    for (const sim of [tuned, ordinary]) {
      const pos = sim.capturePoints[0]?.pos ?? { x: 30, y: 30 };
      sim.addDot(createDot({ id: 1, side: 'A', pos }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: { x: pos.x + 2, y: pos.y } }));
    }
    advance(tuned, 1); advance(ordinary, 1);
    expect(tuned.dots[0]!.hp).toBeLessThan(ordinary.dots[0]!.hp - 1);
  });

  it('keeps absent recovery settings bit-identical to their historical explicit values', () => {
    const def = physicsDefinition(mapped);
    const explicit = cloneMatchDefinition(def);
    Object.assign(explicit.tuning, { regenPerSecond: 0.5, regenDelay: 4 });
    const a = createMatchSimulation(def).sim;
    const b = createMatchSimulation(explicit).sim;
    addWounded(a); addWounded(b);
    advance(a, 12); advance(b, 12);
    expect(a.dots).toEqual(b.dots);
    expect(a.capturePoints).toEqual(b.capturePoints);
  });
});

describe('snapshotted waiting-army watch', () => {
  it.each([true, false])('allows a shorter waiting watch without changing the absent24 default (map=%s)', mapped => {
    const def = physicsDefinition(mapped, { armySize: 1 });
    def.participants = [{ id: 'A', side: 'A', kind: 'human' }];
    if (mapped) def.map!.entities.push({ kind: 'spawnZone', id: 'muster', side: 'A', pos: { x: 50, y: 50 }, radius: 4 });
    const limited = cloneMatchDefinition(def);
    limited.tuning.waitingArmyWatch = 12;
    const ordinary = createMatchSimulation(def).sim;
    const tuned = createMatchSimulation(limited).sim;
    const start = { ...tuned.dots[0]!.pos };
    for (const sim of [ordinary, tuned]) sim.addDot(createDot({ id: 2, side: 'B', pos: { x: start.x + 18, y: start.y } }));
    advance(ordinary, 1); advance(tuned, 1);
    expect(tuned.dots[0]!.pos).toEqual(start);
    expect(ordinary.dots[0]!.pos.x).toBeGreaterThan(start.x + 5);
  });

  it('changes only the seeded waiting army, retaining an authored watchman’s own reach', () => {
    const def = physicsDefinition(true, { armySize: 1, waitingArmyWatch: 12 });
    def.participants = [{ id: 'A', side: 'A', kind: 'human' }];
    def.map!.entities.push(
      { kind: 'spawnZone', id: 'muster', side: 'A', pos: { x: 50, y: 50 }, radius: 4 },
      { kind: 'unit', id: 'watchman', side: 'A', role: 'combatant', pos: { x: 50, y: 100 }, watch: 24 },
      { kind: 'unit', id: 'near-army', side: 'B', role: 'combatant', pos: { x: 68, y: 50 } },
      { kind: 'unit', id: 'near-watchman', side: 'B', role: 'combatant', pos: { x: 68, y: 100 } },
    );
    const sim = createMatchSimulation(def).sim;
    advance(sim, 1);
    expect(sim.dots[0]!.pos.x).toBe(50);
    expect(sim.dots.find(d => d.entityId === 'watchman')!.pos.x).toBeGreaterThan(55);
  });
});

describe('authored soldiers waiting for orders', () => {
  function waiting(watch: number, enabled = true): MatchDefinition {
    const def = physicsDefinition(true, { armySize: 0, waitingArmyWatch: watch, ...(enabled ? { authoredWaitingWatch: true as const } : {}) });
    def.participants = [{ id: 'A', side: 'A', kind: 'human' }, { id: 'B', side: 'B', kind: 'ai', aiTier: 'medium' }];
    def.ruleset = { timers: [], triggers: [] };
    def.map!.entities.push(
      { kind: 'unit', id: 'soldier', side: 'A', role: 'combatant', pos: { x: 50, y: 50 } },
      { kind: 'unit', id: 'foe', side: 'B', role: 'combatant', pos: { x: 68, y: 50 } },
    );
    return def;
  }

  it('lets a human-authored soldier respond within the selected opening watch reach', () => {
    const broad = createMatchSimulation(waiting(24)).sim;
    const short = createMatchSimulation(waiting(12)).sim;
    advance(broad, 1); advance(short, 1);
    expect(broad.dots.find(d => d.entityId === 'soldier')!.pos.x).toBeGreaterThan(55);
    expect(short.dots.find(d => d.entityId === 'soldier')!.pos.x).toBe(50);
  });

  it('preserves previously recorded definitions without the authored-watch opt-in', () => {
    const sim = createMatchSimulation(waiting(24, false)).sim;
    advance(sim, 1);
    expect(sim.dots.find(d => d.entityId === 'soldier')!.pos).toEqual({ x: 50, y: 50 });
  });

  it('ends the opening watch when the player orders the soldier away', () => {
    const sim = createMatchSimulation(waiting(24)).sim;
    advance(sim, 0.25);
    const soldier = sim.dots.find(d => d.entityId === 'soldier')!;
    expect(soldier.pos.x).toBeGreaterThan(50);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [soldier.id] }, path: [{ x: 35, y: 50 }] }, sim.navGrid);
    advance(sim, 2);
    expect(soldier.pos.x).toBeLessThan(40);
  });

  it('keeps an authored route moving away from a nearby enemy', () => {
    const def = waiting(24);
    const soldier = def.map!.entities.find(e => e.id === 'soldier')!;
    if (soldier.kind !== 'unit') throw new Error('Missing soldier fixture');
    soldier.path = [{ x: 20, y: 50 }];
    const sim = createMatchSimulation(def).sim;
    advance(sim, 1);
    expect(sim.dots.find(d => d.entityId === 'soldier')!.pos.x).toBeLessThan(45);
  });

  it('keeps civilians, scripted owners, AI posts and existing authored watches on their own rules', () => {
    const def = waiting(24);
    def.map!.entities = [
      { kind: 'unit', id: 'civilian', side: 'A', role: 'civilian', pos: { x: 50, y: 30 } },
      { kind: 'unit', id: 'scripted', side: 'A', owner: 'script', role: 'combatant', pos: { x: 50, y: 70 } },
      { kind: 'unit', id: 'guard', side: 'A', guard: 4, role: 'combatant', pos: { x: 50, y: 110 } },
      { kind: 'unit', id: 'own-watch', side: 'A', watch: 6, role: 'combatant', pos: { x: 50, y: 150 } },
      ...[30, 70, 110, 150].map(y => ({ kind: 'unit' as const, id: `foe-${y}`, side: 'B', role: 'combatant' as const, pos: { x: 68, y } })),
    ];
    const sim = createMatchSimulation(def).sim;
    advance(sim, 1);
    expect(sim.dots.map(d => d.pos)).toEqual(def.map!.entities.map(e => ({ ...e.pos })));
  });
});

describe('physics definition replay', () => {
  it('reproduces explicit combat, recovery, speed and watch settings through record and serialization', () => {
    const def = physicsDefinition(true, { armySize: 1, maxSpeed: 15, woundedPace: 0.6, waitingArmyWatch: 12, authoredWaitingWatch: true, regenPerSecond: 0.15, regenDelay: 10, attackDamagePerSecond: 2.5 });
    def.participants = [{ id: 'A', side: 'A', kind: 'human' }];
    def.map!.entities.push(
      { kind: 'spawnZone', id: 'muster', side: 'A', pos: { x: 50, y: 50 }, radius: 4 },
      { kind: 'unit', id: 'enemy', side: 'B', role: 'combatant', pos: { x: 52, y: 50 } },
      { kind: 'unit', id: 'watcher', side: 'A', role: 'combatant', pos: { x: 80, y: 150 } },
      { kind: 'unit', id: 'watched-foe', side: 'B', role: 'combatant', pos: { x: 89, y: 150 } },
      { kind: 'unit', id: 'wounded', side: 'A', role: 'civilian', wounded: true, pos: { x: 30, y: 100 }, path: [{ x: 170, y: 100 }] },
      { kind: 'region', id: 'near', shape: 'circle', pos: { x: 52, y: 50 }, radius: 6 },
      { kind: 'region', id: 'away', shape: 'circle', pos: { x: 170, y: 50 }, radius: 6 },
    );
    def.ruleset = { timers: [], triggers: [{ id: 'withdraw', when: 'everyTick', conditions: [{ kind: 'timerElapsed', ticks: 60 }], effects: [{ kind: 'march', side: 'B', regionId: 'near', route: ['away'] }], enabled: true, once: true }] };
    const sim = createMatchSimulation(def).sim;
    const events: LogEvent[] = [];
    const logger = new MatchLogger(event => events.push(event));
    logger.runStart({ runId: 'physics', mode: 'solo', difficulty: 'medium', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: def });
    for (let tick = 1; tick <= 1200; tick++) { sim.step(DT); logger.observe(sim, tick); }
    const replayed = runReplay(parseReplay(serializeEvents(events)), { maxTicks: 1200 }).sim;
    expect(replayed.dots).toEqual(sim.dots);
    expect(replayed.capturePoints).toEqual(sim.capturePoints);
    expect(replayed.getMatchResult()).toEqual(sim.getMatchResult());
  });
});
