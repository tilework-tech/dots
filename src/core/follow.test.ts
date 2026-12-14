/**
 * Followers: a dot that joins the player's side without an order of its own (Ravensburg's
 * freed prisoners) walks after the nearest of its side's soldiers until it is given one —
 * exercised through the public `Simulation` and real move orders only.
 */
import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Dot } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;
const step = (sim: Simulation, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i++) sim.step(DT);
};
const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const dot = (sim: Simulation, id: number): Dot => sim.dots.find((d) => d.id === id)!;
const order = (sim: Simulation, ids: number[], to: Vec2) => applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids }, path: [to] }, sim.navGrid);

function field(obstacles: { pos: Vec2; radius: number }[] = []): Simulation {
  return new Simulation({ reinforcementPool: 0, world: { width: 300, height: 200 }, obstacles, ruleset: { timers: [], triggers: [] } });
}
const soldier = (id: number, pos: Vec2) => createDot({ id, side: 'A', pos });
const follower = (id: number, pos: Vec2) => createDot({ id, side: 'A', pos, follow: true });

describe('a follower', () => {
  it('walks to the nearest of its side\'s soldiers and stands by him', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(200, 100)));
    sim.addDot(soldier(2, vec(40, 180)));
    sim.addDot(follower(3, vec(120, 100)));

    step(sim, 11);

    expect(dist(dot(sim, 3).pos, dot(sim, 1).pos)).toBeLessThan(10);
  });

  it('goes along when that soldier marches off', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(150, 100)));
    sim.addDot(follower(2, vec(140, 100)));
    order(sim, [1], vec(150, 180));

    step(sim, 10);

    expect(dist(dot(sim, 2).pos, dot(sim, 1).pos)).toBeLessThan(10);
  });

  it('walks round cover to reach him', () => {
    const sim = field([{ pos: vec(150, 100), radius: 20 }]);
    sim.addDot(soldier(1, vec(200, 100)));
    sim.addDot(follower(2, vec(100, 100)));

    step(sim, 14);

    expect(dist(dot(sim, 2).pos, dot(sim, 1).pos)).toBeLessThan(10);
  });

  it('never follows another follower, a civilian or the enemy', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(180, 100)));
    sim.addDot(follower(2, vec(60, 100)));
    sim.addDot(follower(3, vec(80, 100)));
    sim.addDot(createDot({ id: 4, side: 'A', role: 'civilian', pos: vec(70, 120) }));
    sim.addDot(createDot({ id: 5, side: 'B', pos: vec(70, 160) }));

    step(sim, 16);

    expect(dist(dot(sim, 2).pos, dot(sim, 1).pos)).toBeLessThan(14);
  });

  it('stops following once it is given an order of its own', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(150, 100)));
    sim.addDot(follower(2, vec(140, 100)));
    order(sim, [2], vec(60, 60));
    step(sim, 1);
    order(sim, [1], vec(250, 160));

    step(sim, 10);

    expect(dist(dot(sim, 2).pos, vec(60, 60))).toBeLessThan(6);
  });

  it('stands off the soldier it follows, rather than shoving him off his ground', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(150, 100)));
    for (let i = 0; i < 6; i++) sim.addDot(follower(2 + i, vec(60, 70 + i * 12)));

    step(sim, 14);

    expect(dist(dot(sim, 1).pos, vec(150, 100))).toBeLessThan(1.5);
    for (let i = 0; i < 6; i++) expect(dist(dot(sim, 2 + i).pos, dot(sim, 1).pos)).toBeLessThan(14);
  });

  it('does not follow a guard or a scripted march of its side', () => {
    const sim = field();
    sim.addDot(soldier(1, vec(250, 100)));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(100, 60), guard: { post: vec(100, 60), radius: 5 } }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(100, 140), scripted: true }));
    sim.addDot(follower(4, vec(100, 100)));

    step(sim, 18);

    expect(dist(dot(sim, 4).pos, dot(sim, 1).pos)).toBeLessThan(12);
  });

  it('stands where it is when no soldier of its side is left', () => {
    const sim = field();
    sim.addDot(follower(1, vec(100, 100)));

    step(sim, 3);

    expect(dist(dot(sim, 1).pos, vec(100, 100))).toBeLessThan(1);
  });
});
