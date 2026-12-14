import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { ENGAGEMENT } from './engagement';
import { Simulation } from './simulation';
import { applyMoveOrder } from '../input/order';
import { distance, vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation engagement (obey the most recent order)', () => {
  it('lets a fighting dot break off and obey a fresh order to move away', () => {
    const leashRadius = 3;
    const sim = new Simulation({
      leashRadius,
      attackDamagePerSecond: 2,
      contactRange: 0.1,
    });
    // Blue holds a post at the origin (ordered there, so it is already fighting):
    // a tough enemy sits in contact right next to it, so blue is locked in combat.
    const blue = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(0, 0), arrived: true, maxHp: 1000 }),
    );
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    // Let them grind for a moment, then order blue to retreat far to the left —
    // the most recent action must win over the ongoing fight.
    step(sim, 30);
    applyMoveOrder(sim.dots, {
      owner: 'A',
      selection: { kind: 'radius', center: vec(0, 0), radius: 5 },
      path: [vec(-20, 0)],
    });
    step(sim, 120);

    // Blue actually left the fight: it is well past its old leash toward the new
    // destination, not clamped next to the enemy it was fighting.
    expect(blue.pos.x).toBeLessThan(-leashRadius - 1);
  });

  it('drives a dot ordered past an enemy through to its destination, fighting only in passing', () => {
    const sim = new Simulation({
      leashRadius: 3,
      attackDamagePerSecond: 2,
      contactRange: 0.1,
    });
    // Blue charges toward a point well beyond the defender (large HP so the
    // assertion always reads a living charger, never a stale post-death position).
    const blue = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(20, 0), maxHp: 1000 }),
    );
    // A tough defender sitting just off the charge line, holding no order of its
    // own. Blue was commanded past it, so it must keep going, not stop and hold.
    const red = sim.addDot(
      createDot({ id: 2, side: 'B', pos: vec(5, 1.2), maxHp: 1000 }),
    );
    const redStart = red.hp;

    step(sim, 240); // 4s: unobstructed, blue reaches x≈20 well within this.

    // Blue drove past the enemy to its commanded destination (beyond the reach at
    // which a halted dot turns on a foe) instead of latching onto the fight...
    expect(blue.pos.x).toBeGreaterThan(18);
    // ...and it did trade damage with the defender as it brushed past.
    expect(redStart - red.hp).toBeGreaterThan(0);
  });

  it('does not divert a moving dot toward an enemy off to the side of its path', () => {
    const sim = new Simulation({
      leashRadius: 3,
      attackDamagePerSecond: 2,
      contactRange: 0.1,
    });
    const blue = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(30, 0) }),
    );
    // An enemy well off the charge line (perpendicular). Blue must not chase it.
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(0, 6), maxHp: 1000 }));

    step(sim, 60);

    // Blue kept driving down its drawn line, not sideways toward the enemy.
    expect(blue.pos.x).toBeGreaterThan(3);
    expect(Math.abs(blue.pos.y)).toBeLessThan(0.5);
  });
});

describe('Simulation engagement (static leash)', () => {
  it('a holding dot lunges within its leash to keep contact with a nearby enemy', () => {
    const leashRadius = 3;
    const sim = new Simulation({
      leashRadius,
      attackDamagePerSecond: 2,
      contactRange: 0.1,
    });
    // Blue is holding a post at the origin (ordered there, so it is "arrived").
    const blue = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(0, 0), maxHp: 1000 }),
    );
    // Red sits just outside blue's contact reach (2.1) but inside its leash reach.
    const red = sim.addDot(
      createDot({ id: 2, side: 'B', pos: vec(2.6, 0), maxHp: 1000 }),
    );
    const redStart = red.hp;

    step(sim, 120);

    // Blue stepped off its post enough to reach and damage the straggler...
    expect(redStart - red.hp).toBeGreaterThan(0);
    // ...but never strayed beyond its leash radius from the post.
    expect(distance(blue.pos, vec(0, 0))).toBeLessThanOrEqual(leashRadius + 1e-6);
  });

  it('does not let a holding dot chase an enemy beyond its leash radius', () => {
    const sim = new Simulation({
      leashRadius: 3,
      engageReach: 10,
      attackDamagePerSecond: 2,
      contactRange: 0.1,
    });
    const blue = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(0, 0), maxHp: 1000 }),
    );
    // Red is close enough to draw blue's attention but beyond its leash: blue
    // leans toward it and stops at the leash, never chasing it down.
    const red = sim.addDot(
      createDot({ id: 2, side: 'B', pos: vec(7, 0), maxHp: 1000 }),
    );
    const redStart = red.hp;

    let farthest = 0;
    for (let i = 0; i < 120; i++) {
      sim.step(1 / 60);
      farthest = Math.max(farthest, distance(blue.pos, vec(0, 0)));
    }

    expect(farthest).toBeGreaterThan(2); // it leaned toward red...
    expect(farthest).toBeLessThanOrEqual(3 + 1e-6); // ...only as far as its leash
    expect(red.hp).toBe(redStart); // never reached it
  });

  it('pays no heed to an enemy beyond its engage reach', () => {
    const sim = new Simulation({ leashRadius: 3, engageReach: 10, attackDamagePerSecond: 2, contactRange: 0.1 });
    const blue = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(0, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(14, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(distance(blue.pos, vec(0, 0))).toBeLessThan(0.5);
  });
});

describe('Simulation regen (enemy proximity, not just contact)', () => {
  it('blocks regen while an enemy is near even without contact', () => {
    const sim = new Simulation({ regenPerSecond: 1, regenDelay: 0, regenBlockRange: 2 });
    // A wounded dot holding in place (no order => it does not leash).
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }),
    );
    // Enemy just outside contact reach (2.1) but clearly nearby; also un-ordered,
    // so neither dot moves and they simply sit ~0.6 apart edge-to-edge.
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2.6, 0), maxHp: 1000 }));

    step(sim, 60);

    expect(a.hp).toBe(2); // proximity suppressed healing despite no contact
  });

  it('lets a wounded dot regen once no enemy is near', () => {
    const sim = new Simulation({ regenPerSecond: 1, regenDelay: 0, regenBlockRange: 2 });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }),
    );
    // Enemy far away: no proximity, so regen proceeds.
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(50, 0), maxHp: 1000 }));

    step(sim, 60);

    expect(a.hp).toBeGreaterThan(2);
  });
});

describe('Simulation engagement determinism', () => {
  it('steps an engagement scenario bit-identically across two runs', () => {
    function build(): Simulation {
      const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(10, 0) }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(5, 0.7), maxHp: 50 }));
      sim.addDot(createDot({ id: 3, side: 'A', pos: vec(20, 0), target: vec(20, 0), maxHp: 50 }));
      sim.addDot(createDot({ id: 4, side: 'B', pos: vec(22, 0.5), maxHp: 50 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 300);
    step(s2, 300);

    expect(s1.dots.length).toBe(s2.dots.length);
    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
      expect(s1.dots[i]!.vel.x).toBe(s2.dots[i]!.vel.x);
      expect(s1.dots[i]!.vel.y).toBe(s2.dots[i]!.vel.y);
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
    }
  });
});

describe('contact resistance', () => {
  function moving(direction: { x: number; y: number }, enemySide = 'B') {
    const sim = new Simulation({ attackDamagePerSecond: 0, regenPerSecond: 0 });
    const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: direction }));
    const length = Math.hypot(direction.x, direction.y);
    dot.vel = { x: direction.x / length * 10, y: direction.y / length * 10 };
    const enemy = sim.addDot(createDot({ id: 2, side: enemySide, pos: vec(2.05, 0) }));
    return { sim, dot, enemy };
  }

  it('caps forward and sideways speed on contact', () => {
    const forward = moving(vec(30, 0));
    forward.sim.step(DT);
    expect(forward.dot.vel.x).toBeCloseTo(ENGAGEMENT.forwardSpeed * 10);
    const sideways = moving(vec(0, 30));
    sideways.sim.step(DT);
    expect(sideways.dot.vel.y).toBeCloseTo(ENGAGEMENT.sidewaysSpeed * 10);
  });

  it('keeps full speed when deliberately withdrawing, or passing friendly dots', () => {
    const retreat = moving(vec(-30, 0));
    retreat.sim.step(DT);
    expect(retreat.dot.vel.x).toBeCloseTo(-10);
    const friendly = moving(vec(0, 30), 'A');
    friendly.sim.step(DT);
    expect(friendly.dot.vel.y).toBeCloseTo(10);
  });

  it('retains resistance across brief contact gaps, then releases it', () => {
    const { sim, dot, enemy } = moving(vec(0, 30));
    sim.step(DT);
    enemy.pos = vec(50, 50);
    step(sim, 6);
    expect(dot.engagement!.remaining).toBeCloseTo(ENGAGEMENT.releaseSeconds - 6 * DT);
    expect(dot.vel.y).toBeLessThan(5);
    step(sim, 36);
    expect(dot.engagement).toBeUndefined();
    expect(dot.vel.y).toBeGreaterThan(5);
  });

  it('makes a pass along an enemy line last longer than along a friendly line', () => {
    function pass(side: string) {
      const { sim, dot } = moving(vec(0, 30), side);
      for (let i = 1; i < 8; i++) sim.addDot(createDot({ id: i + 2, side, pos: vec(2.05, i * 2) }));
      step(sim, 60);
      return dot.pos.y;
    }
    // Contact friction holds the slide back; the dot regains full speed quickly once clear of the line.
    expect(pass('B')).toBeLessThan(pass('A') * 0.85);
  });
});
