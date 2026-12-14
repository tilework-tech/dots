import { describe, expect, it } from 'vitest';
import { createDot, DEFAULT_DOT_MAX_HP } from './dot';
import { NEUTRAL_SIDE } from './matchdef';
import { Simulation } from './simulation';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Civilian combat behaviour', () => {
  it('a civilian deals no damage to an adjacent enemy, yet the enemy still damages the civilian', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1, reinforcementPool: 0 });
    // A player-side civilian touching an enemy combat dot with huge health.
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    const enemy = sim.dots.find((d) => d.id === 2)!;
    const civilian = sim.dots.find((d) => d.id === 1)!;
    // The civilian never attacks, so the enemy took zero damage.
    expect(enemy.hp).toBe(1000);
    // But the civilian is fragile: the enemy still hits it.
    expect(civilian.hp).toBeLessThan(DEFAULT_DOT_MAX_HP);
  });

  it('deals no combat damage to a civilian while it is still an unrescued neutral', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1, reinforcementPool: 0 });
    // A neutral civilian in contact with an enemy. On this tick the civilian is
    // still neutral when combat resolves, so the enemy deals it no damage (only
    // afterwards does contact recruit it — covered by the recruitment tests).
    sim.addDot(createDot({ id: 1, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 1);

    const civilian = sim.dots.find((d) => d.id === 1)!;
    expect(civilian.hp).toBe(DEFAULT_DOT_MAX_HP);
  });
});

describe('Civilian reinforcement and ground-out exclusion', () => {
  it('a civilian death spends no reinforcement pool and never respawns', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    // A frail A civilian dies to an immortal enemy. A normal dot would draw the pool
    // down and respawn; a civilian's death is permanent.
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    expect(sim.getPool('A')).toBe(5);
    expect(sim.dots.some((d) => d.side === 'A')).toBe(false);
  });

  it('grounds out a side whose only remaining dot is a civilian', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 1,
      respawnDelay: 0,
      spawnA: vec(100, 0), // A respawns straight back into the kill zone
      capturePoints: [{ pos: vec(0, 500), radius: 5, owner: null }], // far, untouched
    });
    // A's combat dot and its lone reinforcement both die in the kill zone, spending
    // A's whole pool. A civilian survives far away and must NOT keep A in the match.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(100, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(102, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'A', role: 'civilian', pos: vec(-500, -500) }));

    step(sim, 400);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'groundOut' });
  });
});

describe('Civilian recruitment by contact', () => {
  it('converts a neutral civilian to the side and owner of a dot that touches it', () => {
    const sim = new Simulation({ contactRange: 0.1, reinforcementPool: 0 });
    sim.addDot(createDot({ id: 1, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', owner: 'A', pos: vec(2, 0) }));

    step(sim, 1);

    const civilian = sim.dots.find((d) => d.id === 1)!;
    expect(civilian.side).toBe('A');
    expect(civilian.owner).toBe('A');
  });

  it('lets any side recruit a neutral it reaches (a multi-team race)', () => {
    const sim = new Simulation({ contactRange: 0.1, reinforcementPool: 0 });
    // Two neutrals, one reached by an A dot, one reached by a B dot.
    sim.addDot(createDot({ id: 1, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(100, 0) }));
    sim.addDot(createDot({ id: 10, side: 'A', pos: vec(2, 0) }));
    sim.addDot(createDot({ id: 11, side: 'B', pos: vec(102, 0) }));

    step(sim, 1);

    expect(sim.dots.find((d) => d.id === 1)!.side).toBe('A');
    expect(sim.dots.find((d) => d.id === 2)!.side).toBe('B');
  });

  it('makes a rescued civilian vulnerable to the enemy it was safe from while neutral', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1, reinforcementPool: 0 });
    // A neutral civilian flanked by a friendly rescuer (A) and an enemy (B). While
    // neutral the enemy ignores it; once A recruits it, B starts hitting it.
    sim.addDot(createDot({ id: 1, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', owner: 'A', pos: vec(2, 0) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(-2, 0), maxHp: 1000 }));

    step(sim, 60);

    const civilian = sim.dots.find((d) => d.id === 1)!;
    expect(civilian.side).toBe('A');
    expect(civilian.hp).toBeLessThan(DEFAULT_DOT_MAX_HP);
  });

  it('breaks a simultaneous recruit by lowest recruiter id, regardless of side', () => {
    const sim = new Simulation({ contactRange: 0.1, reinforcementPool: 0 });
    // An A dot (id 3) and a B dot (id 2) both touch the same neutral on the same
    // tick; the lower recruiter id wins — proving the rule is id-based, not
    // biased toward the player's side.
    sim.addDot(createDot({ id: 1, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(2, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(-2, 0) }));

    step(sim, 1);

    expect(sim.dots.find((d) => d.id === 1)!.side).toBe('B');
  });
});

describe('Civilian is a non-combatant across every combat system', () => {
  it('exerts no cohesion pressure on an enemy formation (unlike combatants)', () => {
    const cluster = [vec(0, 0), vec(2.2, 0), vec(4.4, 0), vec(0, 2.2), vec(2.2, 2.2), vec(4.4, 2.2)];
    const attackers = [vec(-2, 0), vec(-2, 2.2), vec(6.4, 0), vec(6.4, 2.2), vec(2.2, -2), vec(2.2, 4.2)];
    const maxEnemyCohesionLoss = (attackerRole: 'combatant' | 'civilian'): number => {
      const sim = new Simulation({ attackDamagePerSecond: 0, contactRange: 0.2 });
      let id = 1;
      for (const p of cluster) sim.addDot(createDot({ id: id++, side: 'B', pos: p, maxHp: 1000 }));
      for (const p of attackers) sim.addDot(createDot({ id: id++, side: 'A', role: attackerRole, pos: p, maxHp: 1000 }));
      step(sim, 180);
      return Math.max(...sim.dots.filter((d) => d.side === 'B').map((d) => d.cohesionLoss ?? 0));
    };

    // Combatants pressing from many sides disrupt the enemy formation...
    expect(maxEnemyCohesionLoss('combatant')).toBeGreaterThan(0);
    // ...but civilians deal no damage, so they exert no cohesion pressure at all.
    expect(maxEnemyCohesionLoss('civilian')).toBe(0);
  });

  it('does not engage (slow) an enemy the way a combatant does', () => {
    const enemyIsEngaged = (contactRole: 'combatant' | 'civilian'): boolean => {
      const sim = new Simulation({ contactRange: 0.1, reinforcementPool: 0 });
      sim.addDot(createDot({ id: 1, side: 'B', pos: vec(0, 0), target: vec(10, 0), maxHp: 1000 }));
      sim.addDot(createDot({ id: 2, side: 'A', role: contactRole, pos: vec(2, 0), maxHp: 1000 }));
      sim.step(DT);
      return sim.dots.find((d) => d.id === 1)!.engagement !== undefined;
    };

    expect(enemyIsEngaged('combatant')).toBe(true);
    expect(enemyIsEngaged('civilian')).toBe(false);
  });

  it('a holding combatant does not lunge at an unrescued neutral civilian', () => {
    const sim = new Simulation({ contactRange: 0.1, reinforcementPool: 0 });
    // A guard holding its post, with a neutral civilian within lunge (leash) range
    // but outside contact range.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), target: vec(0, 0), arrived: true }));
    sim.addDot(createDot({ id: 2, side: NEUTRAL_SIDE, role: 'civilian', pos: vec(4, 0) }));

    step(sim, 120);

    // The guard holds its post (no lunge) and never reaches/recruits the civilian.
    expect(sim.dots.find((d) => d.id === 1)!.pos.x).toBeLessThan(0.5);
    expect(sim.dots.find((d) => d.id === 2)!.side).toBe(NEUTRAL_SIDE);
  });
});
