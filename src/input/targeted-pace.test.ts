import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from './order';
import type { MoveOrder } from './order';
import { createMatchSimulation } from '../app/match';
import { cloneMatchDefinition, DEFAULT_TUNING, MATCH_DEFINITION_VERSION } from '../core/matchdef';
import type { MatchDefinition, Tuning } from '../core/matchdef';
import type { Simulation } from '../core/simulation';
import { createPayload } from '../core/payload';
import { LockstepSession } from '../net/lockstep';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import type { LogEvent } from '../logging/events';
import { parseReplay } from '../replay/parse';
import { runReplay } from '../replay/engine';

const DT = 1 / 60;
function definition(tuning: Partial<Tuning> = {}): MatchDefinition {
  return { version: MATCH_DEFINITION_VERSION, seed: 3, modeId: 'mission', sides: [{ id: 'A', color: 'blue' }, { id: 'B', color: 'red' }], participants: [],
    tuning: { ...DEFAULT_TUNING, armySize: 0, reinforcementPool: 0, manoeuvre: true, ...tuning },
    map: { version: 1, bounds: { width: 220, height: 160 }, symmetry: 'none', entities: [
      { kind: 'unit', id: 'fighter', side: 'A', role: 'combatant', pos: { x: 20, y: 30 } },
      { kind: 'unit', id: 'litter', side: 'A', role: 'civilian', pos: { x: 20, y: 42 }, speed: 0.6 },
    ] },
  };
}
function order(x = 150, y = 30): MoveOrder { return { owner: 'A', selection: { kind: 'all' }, path: [{ x, y }] }; }
function travel(def: MatchDefinition, move: MoveOrder, seconds = 3): Simulation {
  const sim = createMatchSimulation(def).sim;
  const session = new LockstepSession({ localPlayer: 'A' });
  for (let tick = 0; tick < seconds * 60; tick++) {
    session.receiveTurn({ tick, player: 'A', orders: tick === 2 ? [move] : [] });
    session.receiveTurn({ tick, player: 'B', orders: [] });
    session.advanceOne(sim, DT);
  }
  return sim;
}
const fighter = (sim: Simulation) => sim.dots.find(d => d.entityId === 'fighter')!;

describe('explicitly targeted whole-army escort pace', () => {
  it('lets fighters march at their native pace on a far order that also selects slow civilians', () => {
    const targeted = travel(definition({ targetedEscortPace: true }), order());
    const legacy = travel(definition(), order());
    expect(fighter(targeted).pos.x).toBeGreaterThan(fighter(legacy).pos.x + 7);
  });

  it('still matches the slowest selected civilian when ordered into its eight-unit ring', () => {
    const targeted = travel(definition({ targetedEscortPace: true }), order(20, 50), 0.5);
    const legacy = travel(definition(), order(20, 50), 0.5);
    expect(targeted.dots).toEqual(legacy.dots);
  });

  it('does not synchronize an endpoint just outside the civilian ring', () => {
    const targeted = travel(definition({ targetedEscortPace: true }), order(20, 50.1), 0.5);
    const legacy = travel(definition(), order(20, 50.1), 0.5);
    expect(fighter(targeted).pos.y).toBeGreaterThan(fighter(legacy).pos.y + 1);
  });

  it('does not treat an enemy civilian as an escort target', () => {
    const def = definition({ targetedEscortPace: true });
    def.map!.entities.push({ kind: 'unit', id: 'enemy-cart', side: 'B', role: 'civilian', pos: { x: 150, y: 30 } });
    const targeted = travel(def, order());
    const legacy = travel(definition(), order());
    expect(fighter(targeted).pos.x).toBeGreaterThan(fighter(legacy).pos.x + 7);
  });

  it.each(['ids', 'radius'] as const)('keeps native pace for a %s selection even when its endpoint is in a civilian ring', kind => {
    const move = order(20, 50);
    move.selection = kind === 'ids' ? { kind, ids: [1, 2] } : { kind, center: { x: 20, y: 36 }, radius: 10 };
    const targeted = travel(definition({ targetedEscortPace: true }), move, 0.5);
    const whole = travel(definition({ targetedEscortPace: true }), order(20, 50), 0.5);
    expect(fighter(targeted).pos.y).toBeGreaterThan(fighter(whole).pos.y + 1);
  });

  it('uses the actual owned payload ring to recognize an escort destination', () => {
    const owned = definition({ targetedEscortPace: true });
    owned.map!.entities.push(createPayload({ id: 'cart', side: 'A', path: [{ x: 70, y: 30 }, { x: 120, y: 30 }], progressTicks: 600, radius: 9 }));
    const enemy = cloneMatchDefinition(owned);
    const cart = enemy.map!.entities.find(e => e.kind === 'payload')!;
    if (cart.kind === 'payload') cart.side = 'B';
    const escort = travel(owned, order(78.5, 30));
    const attack = travel(enemy, order(78.5, 30));
    expect(fighter(attack).pos.x).toBeGreaterThan(fighter(escort).pos.x + 7);
  });

  it('uses the configured wounded pace when matching an escort', () => {
    const wounded = definition({ targetedEscortPace: true, woundedPace: 0.6 });
    const litter = wounded.map!.entities.find(e => e.id === 'litter')!;
    if (litter.kind === 'unit') { delete litter.speed; litter.wounded = true; }
    const reference = definition({ targetedEscortPace: true });
    const tuned = travel(wounded, order(20, 50), 0.5);
    const ordinary = travel(reference, order(20, 50), 0.5);
    expect(fighter(tuned).pos).toEqual(fighter(ordinary).pos);
    expect(fighter(tuned).vel).toEqual(fighter(ordinary).vel);
  });

  it('clears a previous escort cap when a later whole-army order goes elsewhere', () => {
    const sim = createMatchSimulation(definition({ targetedEscortPace: true })).sim;
    const session = new LockstepSession({ localPlayer: 'A' });
    for (let tick = 0; tick < 150; tick++) {
      session.receiveTurn({ tick, player: 'A', orders: tick === 2 ? [order(20, 50)] : tick === 30 ? [order()] : [] });
      session.receiveTurn({ tick, player: 'B', orders: [] });
      session.advanceOne(sim, DT);
    }
    const legacy = travel(definition(), order(), 2.5);
    expect(fighter(sim).pos.x).toBeGreaterThan(fighter(legacy).pos.x + 3);
  });

  it('keeps direct callers without escort context on the legacy whole-army pace', () => {
    const sim = createMatchSimulation(definition()).sim;
    applyMoveOrder(sim.dots, order(), sim.navGrid);
    for (let tick = 0; tick < 180; tick++) sim.step(DT);
    expect(fighter(sim).pos.x).toBeLessThan(39);
  });

  it.each([true, false])('reproduces a serialized targeted=%s match through recorded lockstep orders', enabled => {
    const def = definition(enabled ? { targetedEscortPace: true, woundedPace: 0.6 } : {});
    const sim = createMatchSimulation(def).sim;
    const events: LogEvent[] = [];
    const logger = new MatchLogger(event => events.push(event));
    logger.runStart({ runId: 'targeted-pace', mode: 'solo', difficulty: 'medium', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: def });
    const session = new LockstepSession({ localPlayer: 'A', onTurnApplied: (t, player, applied, count) => logger.order(t, player, applied, count), onTickAdvanced: t => logger.observe(sim, t) });
    for (let tick = 0; tick < 180; tick++) {
      session.receiveTurn({ tick, player: 'A', orders: tick === 2 ? [order()] : [] });
      session.receiveTurn({ tick, player: 'B', orders: [] });
      session.advanceOne(sim, DT);
    }
    const replayed = runReplay(parseReplay(serializeEvents(events)), { maxTicks: 180 }).sim;
    expect(replayed.dots).toEqual(sim.dots);
    expect(replayed.getMatchResult()).toEqual(sim.getMatchResult());
    if (enabled) expect(fighter(sim).pos.x).toBeGreaterThan(45);
    else expect(fighter(sim).pos.x).toBeLessThan(39);
  });
});
