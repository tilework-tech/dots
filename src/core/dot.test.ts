import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { distance, vec } from './vec2';

describe('createDot', () => {
  it('honors the requested radius when resolving collisions', () => {
    const sim = new Simulation();
    // two big dots (radius 2 => diameter 4) spawned overlapping
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), radius: 2 }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(1, 0), radius: 2 }));

    for (let i = 0; i < 50; i++) sim.step(1 / 60);

    // must separate to at least the sum of radii
    expect(distance(a.pos, b.pos)).toBeGreaterThanOrEqual(4 - 0.01);
  });

  it('spawns a dot at full health (hp defaults to maxHp)', () => {
    const dfault = createDot({ id: 1, side: 'A', pos: vec(0, 0) });
    expect(dfault.hp).toBe(dfault.maxHp);

    const custom = createDot({ id: 2, side: 'A', pos: vec(0, 0), maxHp: 12 });
    expect(custom.maxHp).toBe(12);
    expect(custom.hp).toBe(12);
  });

  it('does not alias the caller vectors: mutating the source afterward leaves the dot unchanged', () => {
    const pos = vec(5, 7);
    const target = vec(9, 9);
    const dot = createDot({ id: 1, side: 'A', pos, target });

    // Corrupt the vectors the caller passed in.
    pos.x = 999;
    pos.y = 999;
    target.x = -999;
    target.y = -999;

    expect(dot.pos.x).toBe(5);
    expect(dot.pos.y).toBe(7);
    expect(dot.target?.x).toBe(9);
    expect(dot.target?.y).toBe(9);
  });

  it('spawns with an empty waypoint queue by default', () => {
    const dot = createDot({ id: 1, side: 'A', pos: vec(0, 0) });
    expect(dot.waypoints).toEqual([]);
  });

  it('copies a supplied waypoint queue: mutating the source afterward leaves the dot unchanged', () => {
    const waypoints = [vec(1, 2), vec(3, 4)];
    const dot = createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(1, 2), waypoints });

    // Corrupt both the array and its vectors after construction.
    waypoints.push(vec(9, 9));
    waypoints[0]!.x = -999;

    expect(dot.waypoints).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });
});
