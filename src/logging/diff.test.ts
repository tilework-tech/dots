import { describe, expect, it } from 'vitest';
import { createDot } from '../core/dot';
import { Simulation } from '../core/simulation';
import { vec } from '../core/vec2';
import { diffEvents, readSim } from './diff';
import type { SimReadout } from './diff';
import type { CaptureEvent, DeathEvent, PoolEvent, RespawnEvent } from './events';

const DT = 1 / 60;
function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('diffEvents from real simulation read-outs', () => {
  it('emits a capture event when a point flips owner', () => {
    const sim = new Simulation({
      captureRate: 0.1,
      capturePoints: [{ pos: vec(0, 0), radius: 10, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    const before = readSim(sim);
    let guard = 0;
    while (sim.capturePoints[0]!.owner !== 'A' && guard < 2000) {
      sim.step(DT);
      guard++;
    }
    const after = readSim(sim);

    const events = diffEvents(before, after, 42);
    const capture = events.find((e): e is CaptureEvent => e.type === 'capture');
    expect(capture).toBeDefined();
    expect(capture!.tick).toBe(42);
    expect(capture!.point).toBe(0);
    expect(capture!.from).toBeNull();
    expect(capture!.to).toBe('A');
  });

  it('emits a death and a pool-drawdown event when a dot dies into the respawn queue', () => {
    const sim = new Simulation({
      reinforcementPool: 5,
      respawnDelay: 5,
      spawnA: vec(100, 0),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    const before = readSim(sim);
    step(sim, 60);
    const after = readSim(sim);

    const events = diffEvents(before, after, 10);
    const death = events.find((e): e is DeathEvent => e.type === 'death');
    const poolDraw = events.find((e): e is PoolEvent => e.type === 'pool');
    expect(death).toMatchObject({ tick: 10, id: 1, team: 'A' });
    expect(poolDraw).toMatchObject({ tick: 10, team: 'A', remaining: 4 });
  });

  it('emits a respawn event when a fresh reinforcement appears', () => {
    const sim = new Simulation({
      reinforcementPool: 5,
      respawnDelay: 5,
      spawnA: vec(100, 0),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60); // dot 1 dies and is queued
    const queued = readSim(sim);
    step(sim, 360); // respawn delay elapses; a new dot returns
    const returned = readSim(sim);

    const events = diffEvents(queued, returned, 88);
    const respawn = events.find((e): e is RespawnEvent => e.type === 'respawn');
    expect(respawn).toBeDefined();
    expect(respawn!.tick).toBe(88);
    expect(respawn!.team).toBe('A');
    expect(respawn!.id).not.toBe(1); // a replacement, not a revival
  });

  it('emits no events across a quiet tick where only positions change', () => {
    const sim = new Simulation();
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(50, 0) }));

    const before = readSim(sim);
    step(sim, 30); // the dot glides across empty space — no capture/death/pool change
    const after = readSim(sim);

    expect(diffEvents(before, after, 5)).toEqual([]);
  });

  it('emits a match_end event the tick the result first resolves', () => {
    const ongoing: SimReadout = { dots: [], points: [], pools: { A: 0, B: 0 }, result: null };
    const resolved: SimReadout = {
      ...ongoing,
      result: { winner: 'A', reason: 'groundOut' },
    };

    const events = diffEvents(ongoing, resolved, 777);
    expect(events).toContainEqual({
      type: 'match_end',
      tick: 777,
      result: { winner: 'A', reason: 'groundOut' },
    });
  });
});
