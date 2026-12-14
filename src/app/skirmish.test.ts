/**
 * Behavioural tests for how a solo skirmish opens and paces: the player's army waits
 * for orders, a crowd on a point captures it no faster than a handful, a reinforcement
 * walks up to rejoin its army, and holding ground brings reinforcements up sooner.
 * Each builds the real skirmish definition from the setup builder and runs it through
 * `createMatchSimulation`; only positions, ownership and timings are read.
 */

import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createDot } from '../core/dot';
import type { Simulation } from '../core/simulation';
import type { Vec2 } from '../core/vec2';
import { applyMoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { createMatchSimulation } from './match';
import { objectivesForDef, soloMatchDefinition } from './setup';

const DT = 1 / 60;

function solo(modeId: string, seed = 7): { sim: Simulation; driver: SinglePlayerDriver } {
  const built = soloMatchDefinition(modeId, seed, 'medium');
  if (!built.ok) throw new Error(built.reason);
  const { sim } = createMatchSimulation(built.def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(built.def) }),
  );
  return { sim, driver };
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

describe('skirmish opening', () => {
  it.each(['linear-cp', 'koth'])('leaves the player’s army where it mustered until it is ordered (%s), while the AI sets off', (mode) => {
    const { sim, driver } = solo(mode);
    const start = new Map(sim.dots.map((d) => [d.id, { ...d.pos }]));
    for (let t = 0; t < 60 * 10; t++) driver.runFrame(sim, DT, 1);
    const moved = (side: string) => Math.max(...sim.dots.filter((d) => d.side === side).map((d) => dist(d.pos, start.get(d.id)!)));
    expect(moved('A')).toBeLessThan(1);
    expect(moved('B')).toBeGreaterThan(20);
  });
});

describe('skirmish defence', () => {
  it('has an army given no orders fight the enemy that comes for its base, so the base still stands at 0:45', () => {
    const { sim, driver } = solo('linear-cp');
    const reds = new Set(sim.dots.filter((d) => d.side === 'B').map((d) => d.id));
    const base = sim.capturePoints[0]!;
    let closest = Infinity;
    for (let t = 0; t < 60 * 45 && sim.getMatchResult() === null; t++) {
      driver.runFrame(sim, DT, 1);
      for (const d of sim.dots) if (d.side === 'B' && d.hp > 0) closest = Math.min(closest, dist(d.pos, base.pos));
    }
    expect(closest).toBeLessThan(base.radius + 10); // the enemy did come for the base
    expect(sim.getMatchResult()).toBeNull();
    expect(base.owner).toBe('A');
    const redsDown = [...reds].filter((id) => !sim.dots.some((d) => d.id === id && d.hp > 0)).length;
    expect(redsDown).toBeGreaterThan(0);
  });

  it('lets an ordered soldier go where he is sent, past the enemy, instead of turning to fight', () => {
    const { sim } = solo('linear-cp');
    const a = sim.dots.find((d) => d.side === 'A')!;
    const away = { x: a.pos.x, y: a.pos.y + 20 };
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [a.id] }, path: [away] }, sim.navGrid);
    sim.addDot(createDot({ id: 9000, side: 'B', pos: { x: a.pos.x + 8, y: a.pos.y + 6 }, target: null }));
    for (let t = 0; t < 60 * 12; t++) sim.step(DT);
    expect(a.hp).toBeGreaterThan(0);
    expect(dist(a.pos, away)).toBeLessThan(3);
  });
});

/** The ticks a side's `n` dots, set down on a neutral hill with no one else about, take to capture it. */
function captureTicks(n: number): number {
  const { sim } = solo('koth');
  const hill = sim.capturePoints[0]!;
  sim.dots.splice(0, sim.dots.length);
  for (let k = 0; k < n; k++) {
    const pos = { x: hill.pos.x + ((k % 5) - 2) * 1.5, y: hill.pos.y + (Math.floor(k / 5) - 2) * 1.5 };
    sim.addDot(createDot({ id: 1000 + k, side: 'A', pos, target: pos }));
  }
  let t = 0;
  while (hill.owner !== 'A' && t < 60 * 120) { sim.step(DT); t++; }
  return t;
}

describe('skirmish capture pace', () => {
  it('a crowd on a point takes it no faster than six dots do, and six faster than one', () => {
    const six = captureTicks(6);
    expect(captureTicks(24)).toBe(six);
    expect(captureTicks(1)).toBeGreaterThan(six * 3);
  });
});

describe('skirmish reinforcements', () => {
  it('sends a fallen soldier’s replacement up to rejoin the player’s army instead of idling at the base', () => {
    const { sim } = solo('linear-cp');
    const army = sim.dots.filter((d) => d.side === 'A');
    // March the army well forward, then lose one of them.
    const forward = { x: (army[0]!.pos.x + sim.capturePoints[2]!.pos.x) / 2, y: (army[0]!.pos.y + sim.capturePoints[2]!.pos.y) / 2 };
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [forward] }, sim.navGrid);
    for (let t = 0; t < 60 * 6; t++) sim.step(DT);
    const before = new Set(sim.dots.map((d) => d.id));
    army[0]!.hp = -1; // well past dead, so out-of-combat regen cannot lift it back
    for (let t = 0; t < 60 * 12; t++) sim.step(DT);
    const fresh = sim.dots.filter((d) => d.side === 'A' && !before.has(d.id));
    expect(fresh).toHaveLength(1);
    expect(dist(fresh[0]!.pos, sim.getSpawn('A'))).toBeGreaterThan(15);
  });

  it('brings a side’s reinforcements up sooner while it holds more of the points', () => {
    function respawnTicks(held: number): number {
      const { sim } = solo('linear-cp');
      const a = sim.dots.find((d) => d.side === 'A')!;
      for (let k = 0; k < held; k++) sim.capturePoints[k]!.owner = 'A';
      const before = new Set(sim.dots.map((d) => d.id));
      a.hp = -1;
      let t = 0;
      while (!sim.dots.some((d) => d.side === 'A' && !before.has(d.id)) && t < 60 * 30) { sim.step(DT); t++; }
      return t;
    }
    expect(respawnTicks(3)).toBeLessThan(respawnTicks(1));
  });
});
