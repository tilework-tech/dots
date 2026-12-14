/**
 * Behavioural tests for how a group answers an order: how quickly a dot gets up
 * to speed and turns round, whether a drawn route's bends are followed, and
 * whether a group that arrives next to the enemy fights it. They drive the real
 * `Simulation` + `applyMoveOrder` and read only positions, velocities and health.
 */

import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Dot } from './dot';
import { Simulation } from './simulation';
import { distance } from './vec2';
import type { Vec2 } from './vec2';
import { applyMoveOrder } from '../input/order';

const DT = 1 / 60;
const TOP_SPEED = 10;

function block(sim: Simulation, side: string, n: number, cx: number, cy: number, firstId: number): Dot[] {
  const dots: Dot[] = [];
  for (let k = 0; k < n; k++) {
    const pos = { x: cx + (k % 4) * 2.2, y: cy + Math.floor(k / 4) * 2.2 };
    dots.push(sim.addDot(createDot({ id: firstId + k, side, pos })));
  }
  return dots;
}

function send(sim: Simulation, side: string, dots: readonly Dot[], path: Vec2[]): void {
  applyMoveOrder(sim.dots, { owner: side, selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path });
}

describe('movement response', () => {
  it('gets a dot from rest to 90% of top speed within 0.6 s', () => {
    const sim = new Simulation({ world: { width: 300, height: 100 }, maxSpeed: TOP_SPEED });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 10, y: 50 }, target: { x: 290, y: 50 } }));
    for (let i = 0; i < 36; i++) sim.step(DT);
    expect(dot.vel.x).toBeGreaterThanOrEqual(0.9 * TOP_SPEED);
  });

  it('turns a running dot round to 90% speed the other way within 1 s', () => {
    const sim = new Simulation({ world: { width: 300, height: 100 }, maxSpeed: TOP_SPEED });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 }, target: { x: 290, y: 50 } }));
    for (let i = 0; i < 120; i++) sim.step(DT);
    send(sim, 'A', [dot], [{ x: 5, y: 50 }]);
    for (let i = 0; i < 60; i++) sim.step(DT);
    expect(dot.vel.x).toBeLessThanOrEqual(-0.9 * TOP_SPEED);
  });
});

describe('drawn routes', () => {
  it('walks a group round the bend of an L-shaped stroke instead of cutting the corner', () => {
    const sim = new Simulation({ world: { width: 200, height: 200 } });
    const group = block(sim, 'A', 8, 20, 20, 1);
    // Out east along y=20, then south: the corner is at (120, 20).
    const stroke = [{ x: 22, y: 22 }, { x: 60, y: 20 }, { x: 90, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 60 }, { x: 120, y: 100 }];
    send(sim, 'A', group, stroke);
    const nearestToCorner = group.map(() => Infinity);
    for (let i = 0; i < 60 * 30; i++) {
      sim.step(DT);
      group.forEach((d, k) => { nearestToCorner[k] = Math.min(nearestToCorner[k]!, distance(d.pos, { x: 120, y: 20 })); });
    }
    for (const near of nearestToCorner) expect(near).toBeLessThan(8);
    for (const d of group) expect(distance(d.pos, { x: 120, y: 100 })).toBeLessThan(6);
  });

  // Guard: the drag's first point is where the finger landed, not a stop on the route.
  it('does not walk back to where the drag began before setting off', () => {
    const sim = new Simulation({ world: { width: 200, height: 200 } });
    const group = block(sim, 'A', 8, 40, 40, 1);
    // A drag that starts on the group's far west edge and runs east.
    send(sim, 'A', group, [{ x: 40, y: 42 }, { x: 80, y: 42 }, { x: 120, y: 42 }]);
    const startX = group.map((d) => d.pos.x);
    for (let i = 0; i < 30; i++) sim.step(DT);
    group.forEach((d, k) => expect(d.pos.x).toBeGreaterThan(startX[k]! - 0.5));
  });

  it('sends an AI-style order through its flank waypoint before the target', () => {
    const sim = new Simulation({ world: { width: 200, height: 200 } });
    const group = block(sim, 'A', 6, 20, 100, 1);
    send(sim, 'A', group, [{ x: 23, y: 101 }, { x: 100, y: 30 }, { x: 180, y: 100 }]);
    const closest = group.map(() => Infinity);
    for (let i = 0; i < 60 * 30; i++) {
      sim.step(DT);
      group.forEach((d, k) => { closest[k] = Math.min(closest[k]!, distance(d.pos, { x: 100, y: 30 })); });
    }
    for (const near of closest) expect(near).toBeLessThan(8);
  });
});

describe('arrivals engage', () => {
  it('a group ordered to a spot just short of an enemy block closes and fights it', () => {
    const sim = new Simulation({ world: { width: 200, height: 200 }, regenDelay: 1000 });
    const enemy = block(sim, 'B', 8, 100, 100, 100);
    for (const d of enemy) send(sim, 'B', [d], [{ ...d.pos }]);
    const group = block(sim, 'A', 8, 40, 100, 1);
    // Stop 8 units short of the enemy's front rank.
    send(sim, 'A', group, [{ x: 92, y: 102 }]);
    for (let i = 0; i < 60 * 12; i++) sim.step(DT);
    const enemyHp = enemy.reduce((s, d) => s + Math.max(0, d.hp), 0);
    expect(enemyHp).toBeLessThan(8 * enemy[0]!.maxHp * 0.8);
  });

  // Guard: engaging on arrival must not turn every halt into a charge.
  it('a group that stops well clear of the enemy holds where it was sent', () => {
    const sim = new Simulation({ world: { width: 200, height: 200 } });
    const enemy = block(sim, 'B', 8, 150, 100, 100);
    for (const d of enemy) send(sim, 'B', [d], [{ ...d.pos }]);
    const group = block(sim, 'A', 8, 40, 100, 1);
    send(sim, 'A', group, [{ x: 100, y: 102 }]);
    for (let i = 0; i < 60 * 15; i++) sim.step(DT);
    for (const d of group) expect(distance(d.pos, { x: 100, y: 102 })).toBeLessThan(8);
    for (const d of [...group, ...enemy]) expect(d.hp).toBe(d.maxHp);
  });
});
