/**
 * Mission objective conditions and asymmetric forces, exercised through the public
 * `Simulation` only: build a sim with a ruleset, step it, and read the match result
 * and pools.
 */
import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Region } from './entities';
import type { Condition, Ruleset } from './ruleset';
import { Simulation } from './simulation';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

/** A ruleset whose single trigger declares `winner` the victor once `conditions` hold. */
function winWhen(conditions: Condition[], winner = 'A'): Ruleset {
  return {
    timers: [],
    triggers: [
      {
        id: 'objective',
        when: 'everyTick',
        conditions,
        effects: [{ kind: 'declareVictory', side: winner, reason: 'objective' }],
        once: true,
        enabled: true,
      },
    ],
  };
}

const SAFE_ZONE: Region = { kind: 'region', id: 'safe', shape: 'circle', pos: vec(50, 0), radius: 5 };

describe('entityAlive / entityDestroyed', () => {
  it('holds a protect objective while the tagged unit lives', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'timerElapsed', ticks: 30 }, { kind: 'entityAlive', entityId: 'vip' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));

    step(sim, 29);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
  });

  it('treats an unknown entity id as not alive', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'entityAlive', entityId: 'nobody' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(0, 0) }));

    step(sim, 30);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('does not award the protect objective after the tagged unit dies', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'timerElapsed', ticks: 120 }, { kind: 'entityAlive', entityId: 'vip' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 200);

    expect(sim.dots.some((d) => d.id === 1)).toBe(false);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('reads a tagged unit as destroyed only after it has been killed', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'entityDestroyed', entityId: 'vip' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(0, 0), hp: 3 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 200);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('treats an unknown entity id as not destroyed', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'entityDestroyed', entityId: 'ghost' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));

    step(sim, 60);

    expect(sim.getMatchResult()).toBeNull();
  });
});

describe('noneOnField', () => {
  function field(condition: Condition): Simulation {
    const sim = new Simulation({ reinforcementPool: 0, regions: [SAFE_ZONE], ruleset: winWhen([condition]) });
    // An A civilian inside the zone, an A civilian and an A combatant outside it, and a B dot far off.
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(10, 0) }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(500, 500) }));
    return sim;
  }

  it('does not hold while a living dot of the side is still on the field', () => {
    const sim = field({ kind: 'noneOnField', side: 'A' });
    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('holds once every dot of the side is gone from the field, dead or got away', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: winWhen([{ kind: 'noneOnField', side: 'A', role: 'civilian' }]) });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));
    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
  });

  it('looks only at dots of the requested role', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: winWhen([{ kind: 'noneOnField', side: 'A', role: 'combatant' }]) });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));
    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
  });

  it('ignores dots standing in the region it is told to except', () => {
    const civilians = new Simulation({ reinforcementPool: 0, regions: [SAFE_ZONE], ruleset: winWhen([{ kind: 'noneOnField', side: 'A', role: 'civilian', exceptRegionId: 'safe' }]) });
    civilians.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    civilians.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));
    step(civilians, 1);
    expect(civilians.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });

    const straggler = field({ kind: 'noneOnField', side: 'A', role: 'civilian', exceptRegionId: 'safe' });
    step(straggler, 1);
    expect(straggler.getMatchResult()).toBeNull();
  });
});

describe('countInRegion', () => {
  function evacuation(atLeast: number, role?: 'combatant' | 'civilian'): Simulation {
    const condition: Condition =
      role === undefined
        ? { kind: 'countInRegion', side: 'A', regionId: 'safe', atLeast }
        : { kind: 'countInRegion', side: 'A', regionId: 'safe', atLeast, role };
    const sim = new Simulation({ reinforcementPool: 0, regions: [SAFE_ZONE], ruleset: winWhen([condition]) });
    // Two A civilians and one A combatant inside the zone, one A civilian outside,
    // and two B dots inside that never count toward A.
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(50, 3) }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(47, 0) }));
    sim.addDot(createDot({ id: 4, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 5, side: 'B', pos: vec(53, 0) }));
    sim.addDot(createDot({ id: 6, side: 'B', pos: vec(50, -3) }));
    return sim;
  }

  it('counts every dot of the side inside the region', () => {
    const met = evacuation(3);
    step(met, 1);
    expect(met.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });

    const unmet = evacuation(4);
    step(unmet, 1);
    expect(unmet.getMatchResult()).toBeNull();
  });

  it('counts only dots of the requested role when one is given', () => {
    const met = evacuation(2, 'civilian');
    step(met, 1);
    expect(met.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });

    const unmet = evacuation(3, 'civilian');
    step(unmet, 1);
    expect(unmet.getMatchResult()).toBeNull();
  });

  it('counts plain combatants when the combatant role is requested', () => {
    const met = evacuation(1, 'combatant');
    step(met, 1);
    expect(met.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });

    const unmet = evacuation(2, 'combatant');
    step(unmet, 1);
    expect(unmet.getMatchResult()).toBeNull();
  });

  it('counts a dot entering the region as it arrives', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: winWhen([{ kind: 'countInRegion', side: 'A', regionId: 'safe', atLeast: 1 }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(20, 0), target: vec(50, 0) }));

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 60 * 20);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
  });
});

describe('sideNearEntity', () => {
  function watched(condition: Condition): Simulation {
    return new Simulation({ reinforcementPool: 0, ruleset: winWhen([condition], 'B') });
  }

  it('fires on the tick a dot of the side comes within the radius of the tagged unit, not before', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'sentry', side: 'A', radius: 10 });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'sentry', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(30, 0), target: vec(0, 0) }));
    const gap = (): number => {
      const [sentry, walker] = [sim.dots.find((d) => d.id === 1)!, sim.dots.find((d) => d.id === 2)!];
      return Math.hypot(sentry.pos.x - walker.pos.x, sentry.pos.y - walker.pos.y);
    };

    let before = gap();
    for (let t = 0; t < 600 && sim.getMatchResult() === null; t++) {
      before = gap();
      sim.step(DT);
    }

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
    expect(gap()).toBeLessThanOrEqual(10);
    expect(before).toBeGreaterThan(10);
  });

  it('watches from wherever the tagged unit has walked to, not from where it stood', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'patrol', side: 'A', radius: 10 });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'patrol', pos: vec(0, 0), target: vec(60, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(60, 5) }));

    step(sim, 60);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 60 * 8);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('stops watching the spot a tagged unit has walked away from', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'patrol', side: 'A', radius: 10 });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'patrol', pos: vec(0, 0), target: vec(-80, 0) }));
    // Reaches the patrol's old post only once the patrol is well past it.
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(60, 0), target: vec(0, 0) }));

    step(sim, 60 * 7);

    expect(sim.dots.find((d) => d.id === 2)!.pos.x).toBeLessThan(5);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('never fires for a unit that has died', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'timerElapsed', ticks: 240 }, { kind: 'sideNearEntity', entityId: 'sentry', side: 'A', radius: 10 }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'sentry', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 300);

    expect(sim.dots.some((d) => d.id === 1)).toBe(false);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('never fires for an unknown entity id', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'nobody', side: 'A', radius: 10 });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'sentry', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(1, 0) }));

    step(sim, 30);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('counts a dot of any role when no role is given', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'sentry', side: 'A', radius: 10 });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'sentry', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', role: 'civilian', pos: vec(0, 5) }));

    step(sim, 1);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('ignores the unit’s own side and dots of another role', () => {
    const sim = watched({ kind: 'sideNearEntity', entityId: 'sentry', side: 'A', radius: 10, role: 'combatant' });
    sim.addDot(createDot({ id: 1, side: 'B', entityId: 'sentry', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(3, 0) }));
    sim.addDot(createDot({ id: 3, side: 'A', role: 'civilian', pos: vec(0, 5) }));

    step(sim, 30);
    expect(sim.getMatchResult()).toBeNull();

    sim.addDot(createDot({ id: 4, side: 'A', pos: vec(0, -6) }));
    step(sim, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });
});

describe('entityInRegion for a payload cart', () => {
  it('fires once the cart, pushed along its track, is inside the region, before it has reached the end of the track', () => {
    // The track runs from x 0 to x 60; the region (radius 5 round x 50) covers its last stretch but not its end.
    const sim = new Simulation({
      sides: ['A', 'B'],
      regions: [SAFE_ZONE],
      payloads: [{ id: 'cart', path: [vec(0, 0), vec(60, 0)], progressTicks: 600, side: 'A', radius: 1000 }],
      ruleset: winWhen([{ kind: 'entityInRegion', entityId: 'cart', regionId: 'safe' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    let ticks = 0;
    while (sim.getMatchResult() === null && ticks < 600) {
      step(sim, 1);
      ticks += 1;
    }

    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
    expect(sim.payloads[0]!.pos.x).toBeGreaterThanOrEqual(45);
    expect(sim.payloads[0]!.progress).toBeLessThan(600);
  });
});

describe('entityInRegion for authored units', () => {
  it('stops reading a tagged unit as inside the region once it dies there', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: winWhen([{ kind: 'timerElapsed', ticks: 120 }, { kind: 'entityInRegion', entityId: 'vip', regionId: 'safe' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(50, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(52, 0), maxHp: 1000 }));

    step(sim, 200);

    expect(sim.dots.some((d) => d.id === 1)).toBe(false);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('fires when the tagged unit reaches the region', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      regions: [SAFE_ZONE],
      ruleset: winWhen([{ kind: 'entityInRegion', entityId: 'vip', regionId: 'safe' }]),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', entityId: 'vip', pos: vec(20, 0), target: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(50, 0) }));

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 60 * 20);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'objective' });
  });
});

describe('forceExhausted', () => {
  it('never fires for a side that is not in the match', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'forceExhausted', side: 'C' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));

    step(sim, 1);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('fires once a side has no combatants and no reinforcements left', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'forceExhausted', side: 'A' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 3 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 200);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('treats a side left with only civilians as exhausted', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'forceExhausted', side: 'A' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(500, 500) }));

    step(sim, 1);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('does not fire while the side still fields a combatant', () => {
    const sim = new Simulation({
      reinforcementPool: 0,
      ruleset: winWhen([{ kind: 'forceExhausted', side: 'A' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-500, -500) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(500, 500) }));

    step(sim, 1);

    expect(sim.getMatchResult()).toBeNull();
  });

  it('does not fire while a reinforcement is still waiting to respawn', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: { A: 1, B: 0 },
      respawnDelay: 60,
      ruleset: winWhen([{ kind: 'forceExhausted', side: 'A' }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.dots.some((d) => d.side === 'A')).toBe(false);
    expect(sim.getPool('A')).toBe(0);
    expect(sim.getPendingRespawns('A')).toBe(1);
    expect(sim.getMatchResult()).toBeNull();
  });
});

describe('lostAtLeast', () => {
  /**
   * An unkillable B dot between an A civilian it kills first and a sturdier A
   * combatant it kills later, while a second A combatant stays alive far away.
   */
  function casualties(condition: Condition): Simulation {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 0,
      ruleset: winWhen([condition], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2.4, 0), hp: 3 }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(-500, 0) }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(1.2, 0), maxHp: 1000 }));
    return sim;
  }

  it('fires once the side has lost enough dots of any role, not before', () => {
    const sim = casualties({ kind: 'lostAtLeast', side: 'A', atLeast: 2 });

    step(sim, 30);
    expect(sim.dots.map((d) => d.id)).toEqual([2, 3, 4]);
    expect(sim.getMatchResult()).toBeNull();

    step(sim, 300);
    expect(sim.dots.map((d) => d.id)).toEqual([3, 4]);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('counts only deaths of the requested role when one is given', () => {
    const civilians = casualties({ kind: 'lostAtLeast', side: 'A', atLeast: 2, role: 'civilian' });
    step(civilians, 330);
    expect(civilians.dots.map((d) => d.id)).toEqual([3, 4]);
    expect(civilians.getMatchResult()).toBeNull();

    const combatants = casualties({ kind: 'lostAtLeast', side: 'A', atLeast: 1, role: 'combatant' });
    step(combatants, 30);
    expect(combatants.getMatchResult()).toBeNull();
    step(combatants, 300);
    expect(combatants.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('counts a combatant death even when a reinforcement replaces it', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: { A: 1, B: 0 },
      respawnDelay: 0.5,
      ruleset: winWhen([{ kind: 'lostAtLeast', side: 'A', atLeast: 1 }], 'B'),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(500, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(502, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.getPool('A')).toBe(0);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'objective' });
  });

  it('does not count evacuated dots as lost', () => {
    const ruleset = winWhen([{ kind: 'lostAtLeast', side: 'A', atLeast: 1 }], 'B');
    ruleset.triggers.push({
      id: 'evacuate',
      when: 'everyTick',
      conditions: [],
      effects: [{ kind: 'evacuate', side: 'A', regionId: 'safe' }],
      once: false,
      enabled: true,
    });
    const sim = new Simulation({ reinforcementPool: 0, regions: [SAFE_ZONE], ruleset });
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: vec(50, 0) }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(-500, 0) }));
    sim.addDot(createDot({ id: 3, side: 'B', pos: vec(500, 500) }));

    step(sim, 60);

    expect(sim.dots.some((d) => d.id === 1)).toBe(false);
    expect(sim.getMatchResult()).toBeNull();
  });

  it('never fires for a side that is not in the match', () => {
    const sim = casualties({ kind: 'lostAtLeast', side: 'C', atLeast: 1 });
    step(sim, 330);
    expect(sim.dots.map((d) => d.id)).toEqual([3, 4]);
    expect(sim.getMatchResult()).toBeNull();
  });
});

describe('asymmetric reinforcement pools', () => {
  it('gives a side missing from the per-side record no reinforcements', () => {
    const sim = new Simulation({ reinforcementPool: { B: 30 } });

    expect(sim.getPool('A')).toBe(0);
    expect(sim.getPool('B')).toBe(30);
  });

  it('draws down only the dying side’s own pool', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: { A: 5, B: 30 },
      respawnDelay: 60,
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 0.5 }));

    step(sim, 60);

    expect(sim.getPool('A')).toBe(5);
    expect(sim.getPool('B')).toBe(29);
  });

  it('eliminates a finite side by ground-out when only its enemy has reinforcements', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: { A: 0, B: 30 },
      // The built-in resolution only runs on a map with capture points.
      capturePoints: [{ pos: vec(0, 500), radius: 5, owner: null }],
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 120);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'groundOut' });
  });
});

describe('clock timers', () => {
  /** A ruleset with one timer of `kind` that runs out at 30 ticks and only says so on the objective line. */
  function ranOut(kind: 'round' | 'clock'): Ruleset {
    return {
      timers: [{ id: 'clock', kind, startTicks: 30 }],
      triggers: [
        {
          id: 'ran-out',
          when: 'everyTick',
          conditions: [{ kind: 'roundTimerExpired', timerId: 'clock' }],
          effects: [{ kind: 'setObjective', text: 'it ran out' }],
          once: true,
          enabled: true,
        },
      ],
    };
  }

  it('runs out like a round timer, but a run-out clock is not overtime: the match goes on as before', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: ranOut('clock') });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    step(sim, 40);

    expect(sim.getMatchStatus().objective?.text).toBe('it ran out');
    expect(sim.getMatchStatus().overtime).toBe(false);
  });

  it('still calls a run-out round timer with the match unresolved overtime', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: ranOut('round') });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0) }));

    step(sim, 40);

    expect(sim.getMatchStatus().overtime).toBe(true);
  });
});
