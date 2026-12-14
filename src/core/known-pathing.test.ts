/**
 * On a hidden map a side routes only round the cover it has scouted: unscouted ground is
 * taken as open, and once its units see cover across their route they re-plan round it.
 */

import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { distance, vec } from './vec2';

const DT = 1 / 60;
const WORLD = { width: 240, height: 80 };
/** A wall across the field at x = 150 with its only gap at the top (free above y ≈ 64). */
const WALL = [3, 9, 15, 21, 27, 33, 39, 45, 51, 57].map((y) => ({ pos: vec(150, y), radius: 6 }));
const START = vec(10, 20);
const GOAL = vec(200, 20);

function field(hidden: boolean, sideBAtWall = false): Simulation {
  const sim = new Simulation({ world: WORLD, obstacles: WALL, ...(hidden ? { hiddenMap: true as const } : {}), spawnA: START, spawnB: vec(230, 75) });
  sim.addDot(createDot({ id: 1, side: 'A', pos: START }));
  if (sideBAtWall) sim.addDot(createDot({ id: 2, side: 'B', pos: vec(136, 50), arrived: true }));
  return sim;
}

function order(sim: Simulation): void {
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [1] }, path: [GOAL] }, (side) => sim.navGridFor(side));
}

describe('routing over what a side knows', () => {
  it('on a known map, plans round the wall from the start', () => {
    const sim = field(false);
    order(sim);
    expect(sim.dots[0]!.waypoints.length).toBeGreaterThan(0);
  });

  it('on a hidden map, heads straight for the goal through ground it has not scouted', () => {
    const sim = field(true);
    order(sim);
    const dot = sim.dots[0]!;
    expect(dot.target).toEqual(GOAL);
    expect(dot.waypoints).toEqual([]);
  });

  it('is not told the way by what the other side has scouted', () => {
    const sim = field(true, true);
    sim.step(DT);
    expect(sim.knows('B', vec(150, 40))).toBe(true);
    expect(sim.knows('A', vec(150, 40))).toBe(false);
    order(sim);
    expect(sim.dots[0]!.waypoints).toEqual([]);
  });

  it('re-plans round the wall once its units see it, and still gets there', () => {
    const sim = field(true);
    order(sim);
    const dot = sim.dots[0]!;
    let replannedAt = -1;
    let maxY = -Infinity;
    for (let i = 0; i < 6000 && !dot.arrived; i++) {
      sim.step(DT);
      maxY = Math.max(maxY, dot.pos.y);
      if (replannedAt < 0 && dot.waypoints.length > 0) replannedAt = dot.pos.x;
    }
    // It found out about the wall from a distance, not by walking into it.
    expect(replannedAt).toBeGreaterThan(0);
    expect(replannedAt).toBeLessThan(150 - 12);
    expect(maxY).toBeGreaterThan(62);
    expect(dot.arrived).toBe(true);
    expect(distance(dot.pos, GOAL)).toBeLessThan(4);
  });

  it('re-plans identically in a second simulation of the same steps', () => {
    const run = (): string => {
      const sim = field(true);
      order(sim);
      for (let i = 0; i < 1500; i++) sim.step(DT);
      const d = sim.dots[0]!;
      return JSON.stringify([d.pos, d.target, d.waypoints]);
    };
    expect(run()).toBe(run());
  });
});
