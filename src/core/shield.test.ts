import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';
import type { Vec2 } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/**
 * A shielded civilian (an escorted VIP): while enough of his own soldiers stand within
 * the shield's radius of him, no blow reaches him; with fewer, he is struck as usual.
 */
describe('a shielded civilian', () => {
  /** The VIP at the origin, a sturdy enemy touching him, and his own soldiers at `posts`, out of the enemy's reach. */
  function scene(posts: Vec2[]): Simulation {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1, reinforcementPool: 0 });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0), maxHp: 7, shield: { radius: 5, guards: 2 } }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));
    posts.forEach((pos, g) => sim.addDot(createDot({ id: 10 + g, side: 'A', pos, maxHp: 1000 })));
    return sim;
  }
  const vipHp = (sim: Simulation): number => sim.dots.find((d) => d.id === 1)?.hp ?? 0;

  it('takes no blow while enough of his own stand round him', () => {
    const sim = scene([vec(-2, 0), vec(-1, -3)]);
    step(sim, 120);
    expect(vipHp(sim)).toBe(7);
  });

  it('is struck as usual with too few of his own round him', () => {
    const sim = scene([vec(-2, 0)]);
    step(sim, 60);
    expect(vipHp(sim)).toBeLessThan(7);
  });

  it('is struck as usual once his guards stand farther off than the shield reaches', () => {
    const sim = scene([vec(-8, 0), vec(0, -8)]);
    step(sim, 60);
    expect(vipHp(sim)).toBeLessThan(7);
  });
});
