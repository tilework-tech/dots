import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { COHESION, FLANK } from './cohesion';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation combat (emergent surround)', () => {
  it('damages an enemy that is in contact, each step', () => {
    const dps = 2;
    const sim = new Simulation({ attackDamagePerSecond: dps, contactRange: 0.1 });
    // radius 1 each => centers a diameter (2) apart means their edges touch.
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0) }));

    const aStart = a.hp;
    const bStart = b.hp;
    const n = 30;
    step(sim, n);

    // Mutual, symmetric: each loses damage-per-second * elapsed time.
    expect(aStart - a.hp).toBeCloseTo(dps * DT * n, 5);
    expect(bStart - b.hp).toBeCloseTo(dps * DT * n, 5);
  });

  it('does not damage an enemy just beyond contact range', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
    // Contact range is edge-to-edge 0.1, so centers 2.1 apart touch. Place them
    // at 2.2 (just outside) to guard the range check against off-by-one.
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2.2, 0) }));

    const aStart = a.hp;
    const bStart = b.hp;
    step(sim, 200);

    expect(a.hp).toBe(aStart);
    expect(b.hp).toBe(bStart);
  });

  it('never damages friendly dots, even while collision packs them together', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
    // Overlapping (distance 1 < diameter 2): collision actively pushes them
    // apart the whole time, but same-team dots must never trade damage.
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    const b = sim.addDot(createDot({ id: 2, side: 'A', pos: vec(1, 0) }));

    const aStart = a.hp;
    const bStart = b.hp;
    step(sim, 200);

    expect(a.hp).toBe(aStart);
    expect(b.hp).toBe(bStart);
  });

  it('attacks only its single nearest enemy in contact (not every enemy in range)', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
    const bigHp = 1000;
    // Attacker touches two enemies at different distances; neither enemy touches
    // the other (they are on perpendicular axes, ~2.86 apart).
    const attacker = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: bigHp }),
    );
    const near = sim.addDot(
      createDot({ id: 2, side: 'B', pos: vec(2.0, 0), maxHp: bigHp }),
    );
    const far = sim.addDot(
      createDot({ id: 3, side: 'B', pos: vec(0, 2.05), maxHp: bigHp }),
    );

    const nearStart = near.hp;
    const farStart = far.hp;
    const n = 60;
    step(sim, n);

    // The attacker hits only the closer enemy, every step; the farther one takes
    // nothing from the attacker (and the two enemies never reach each other).
    expect(nearStart - near.hp).toBeCloseTo(2 * DT * n, 5);
    expect(far.hp).toBe(farStart);
  });

  it('makes a surrounded dot take at least as many blows as it has attackers (deals 1x, takes Nx or more)', () => {
    const dps = 2;
    const sim = new Simulation({ attackDamagePerSecond: dps, contactRange: 0.1 });

    // One dot ringed by three enemies. Ring radius 2.05: past touching (no
    // collision push) but within contact range (2 + 0.1). The three are 120
    // degrees apart, so they are far from each other (never in mutual contact).
    const bigHp = 1000;
    const center = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: bigHp }),
    );
    const ringRadius = 2.05;
    const ring = [0, 120, 240].map((deg, k) => {
      const rad = (deg * Math.PI) / 180;
      return sim.addDot(
        createDot({
          id: k + 2,
          side: 'B',
          pos: vec(ringRadius * Math.cos(rad), ringRadius * Math.sin(rad)),
          maxHp: bigHp,
        }),
      );
    });

    const centerStart = center.hp;
    const ringStart = ring.map((d) => d.hp);
    step(sim, 60);

    const centerLoss = centerStart - center.hp;
    const ringLoss = ring.reduce(
      (sum, d, i) => sum + (ringStart[i]! - d.hp),
      0,
    );

    // Center is attacked by all three (3x) while it only attacks one (1x); blows
    // from off its front land harder still.
    expect(centerLoss).toBeGreaterThan(0);
    expect(centerLoss).toBeGreaterThanOrEqual(3 * ringLoss);
    // ...but never more than every blow landing as a full rear blow on a broken formation.
    expect(centerLoss).toBeLessThanOrEqual(3 * ringLoss * (1 + FLANK.bonus) * (1 + COHESION.maxVulnerability));
  });

  it('removes a dot when its health reaches zero, and the survivor stops taking damage', () => {
    const dps = 2;
    const sim = new Simulation({ attackDamagePerSecond: dps, contactRange: 0.1 });
    // a has plenty of health; b dies after ~0.25s (0.5 / dps). While b lives,
    // both take damage at the same rate, so a loses ~0.5 total, then stops.
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 100 }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 0.5 }));

    step(sim, 60);

    // b (low health) is gone; a remains.
    expect(sim.dots.map((d) => d.id)).toEqual([1]);
    // a lost only ~b's-lifetime worth of health, then stopped (a broken
    // "keeps fighting for all 60 steps" would lose 2.0).
    expect(a.maxHp - a.hp).toBeCloseTo(0.5, 1);
  });

  it('kills both dots on the same step when they finish each other off (a dying dot still lands its blow)', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
    // Equal health, equal mutual damage: both cross zero on the same step. Damage
    // is read before any death is applied, so each lands its final blow and both
    // are removed. If deaths were applied sequentially mid-pass, the lower-id dot
    // would die first and never retaliate, leaving the other alive.
    const a = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.4 }));
    const b = sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 0.4 }));

    step(sim, 60);

    expect(sim.dots.length).toBe(0);
  });

  it('produces identical results across two independent runs, through death and removal', () => {
    function build(): Simulation {
      const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 3 }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 5 }));
      sim.addDot(createDot({ id: 3, side: 'B', pos: vec(0, 2), hp: 5 }));
      sim.addDot(createDot({ id: 4, side: 'A', pos: vec(2, 2), hp: 5 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 300);
    step(s2, 300);

    // Guard against the scenario silently degrading into a no-op determinism
    // check: at least one dot must actually have died and been removed.
    expect(s1.dots.length).toBeLessThan(4);
    expect(s1.dots.map((d) => d.id)).toEqual(s2.dots.map((d) => d.id));
    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
    }
  });
});
