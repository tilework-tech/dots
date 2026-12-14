import { describe, expect, it } from 'vitest';
import { createDot, DEFAULT_DOT_MAX_HP } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation reinforcements (finite pool + on-death respawn)', () => {
  it('respawns a dead dot at the team spawn anchor as a fresh full-health dot, drawing the pool down by one', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    // A frail A dot pinned against a nigh-immortal B dot: A dies in ~0.25s. The
    // spawn anchor is far from the fight so the reinforcement survives.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    // Only A lost a dot, so only A's pool draws down; B's is untouched.
    expect(sim.getPool('A')).toBe(4);
    expect(sim.getPool('B')).toBe(5);

    const reinforcement = sim.dots.find((d) => d.side === 'A')!;
    expect(reinforcement).toBeDefined();
    // A replacement, not a revival of the original dot.
    expect(reinforcement.id).not.toBe(1);
    // It appears at the anchor, at rest, at full health as a default dot.
    expect(reinforcement.pos.x).toBeCloseTo(100, 6);
    expect(reinforcement.pos.y).toBeCloseTo(0, 6);
    expect(reinforcement.vel.x).toBeCloseTo(0, 6);
    expect(reinforcement.vel.y).toBeCloseTo(0, 6);
    expect(reinforcement.hp).toBe(reinforcement.maxHp);
    expect(reinforcement.maxHp).toBe(DEFAULT_DOT_MAX_HP);
    expect(reinforcement.target).toBeNull();
  });

  it('respawns team B symmetrically, from B own anchor and pool', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 0,
      spawnB: vec(-100, 0),
    });
    // Mirror of the basic case with the teams swapped: a frail B dot dies to an
    // immortal A and must respawn from B's own anchor, drawing down B's pool.
    sim.addDot(createDot({ id: 1, side: 'B', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    expect(sim.getPool('B')).toBe(4);
    expect(sim.getPool('A')).toBe(5); // A lost nobody

    const reinforcement = sim.dots.find((d) => d.side === 'B')!;
    expect(reinforcement.pos.x).toBeCloseTo(-100, 6);
    expect(reinforcement.pos.y).toBeCloseTo(0, 6);
    expect(reinforcement.hp).toBe(reinforcement.maxHp);
  });

  it('stops respawning once the pool is empty', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 1,
      respawnDelay: 0,
      spawnA: vec(0, 0), // respawns straight back into the fight
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    // Original A dies (pool 1 -> 0) and respawns once at the fight; that
    // reinforcement re-engages the immortal B and dies too (~3.5s later). With
    // the pool empty there is no third dot.
    step(sim, 400);

    expect(sim.getPool('A')).toBe(0);
    expect(sim.dots.map((d) => d.id)).toEqual([2]); // only the immortal B remains
  });

  it('draws the pool down at death but delays the actual respawn by respawnDelay', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 1, // one second
      spawnA: vec(100, 0),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    // A dies ~0.25s in. At ~0.67s the pool has already been committed, but the
    // 1s respawn timer has not elapsed, so no reinforcement exists yet.
    step(sim, 40);
    expect(sim.getPool('A')).toBe(4);
    expect(sim.dots.length).toBe(1); // only B; the reinforcement has not arrived

    // Well past the delay: the reinforcement now stands at the anchor.
    step(sim, 120);
    expect(sim.dots.length).toBe(2);
    const reinforcement = sim.dots.find((d) => d.side === 'A')!;
    expect(reinforcement.pos.x).toBeCloseTo(100, 6);
    expect(reinforcement.pos.y).toBeCloseTo(0, 6);
  });

  it('respawns from an updated anchor after setSpawn', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    // Move the anchor before the death: the reinforcement must use the new one.
    sim.setSpawn('A', vec(-50, 20));

    step(sim, 60);

    const reinforcement = sim.dots.find((d) => d.side === 'A')!;
    expect(reinforcement.pos.x).toBeCloseTo(-50, 6);
    expect(reinforcement.pos.y).toBeCloseTo(20, 6);
  });

  it('respawns one dot per death when several die on the same step', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 5,
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    // Two independent duels far apart: both frail A dots die together.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(0, 50), hp: 0.5 }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(2, 50), maxHp: 1000 }));

    step(sim, 60);

    // Two A deaths => pool drawn down by exactly two, and two reinforcements.
    expect(sim.getPool('A')).toBe(3);
    const aDots = sim.dots.filter((d) => d.side === 'A');
    expect(aDots.length).toBe(2);
    expect(aDots.every((d) => d.hp === d.maxHp)).toBe(true);
  });

  it('respawns only up to the remaining pool when several die at once', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 1, // only one reinforcement available
      respawnDelay: 0,
      spawnA: vec(100, 0),
    });
    // Two A dots die on the same step, but the pool covers only one of them.
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));
    sim.addDot(createDot({ id: 3, side: 'A', pos: vec(0, 50), hp: 0.5 }));
    sim.addDot(createDot({ id: 4, side: 'B', pos: vec(2, 50), maxHp: 1000 }));

    step(sim, 60);

    expect(sim.getPool('A')).toBe(0); // fully drained, never negative
    const aDots = sim.dots.filter((d) => d.side === 'A');
    expect(aDots.length).toBe(1); // one reinforcement, despite two deaths
  });

  it('performs no reinforcements by default (the pool defaults to zero)', () => {
    const sim = new Simulation({ attackDamagePerSecond: 2, contactRange: 0.1 });
    sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    expect(sim.getPool('A')).toBe(0);
    expect(sim.dots.map((d) => d.id)).toEqual([2]); // A died and did not return
  });

  it('produces identical results across two independent runs, through death and respawn', () => {
    function build(): Simulation {
      const sim = new Simulation({
        attackDamagePerSecond: 2,
        contactRange: 0.1,
        reinforcementPool: 3,
        respawnDelay: 0.5,
        spawnA: vec(50, 0),
      });
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), hp: 0.5 }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 500);
    step(s2, 500);

    // Guard against a degenerate no-op: a reinforcement must actually have
    // spawned (pool drew down and the replacement reached the far anchor).
    expect(s1.getPool('A')).toBeLessThan(3);
    expect(s1.dots.some((d) => d.side === 'A' && d.pos.x > 40)).toBe(true);

    expect(s1.dots.map((d) => d.id)).toEqual(s2.dots.map((d) => d.id));
    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
    }
  });

  it('musters simultaneous respawns into a spaced grid row, not a stack on the anchor', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 10,
      respawnDelay: 0,
      spawnA: vec(100, 0), // far from every fight, so reinforcements just sit and muster
      spawnGridSpacing: 5, // wide, distinct cells that soft-body separation never nudges
    });
    // Three independent duels far apart: three frail A dots die together, so three
    // reinforcements muster from A's single anchor on the same step.
    for (let i = 0; i < 3; i++) {
      sim.addDot(createDot({ id: 2 * i + 1, side: 'A', pos: vec(0, 40 * i), hp: 0.5 }));
      sim.addDot(createDot({ id: 2 * i + 2, side: 'B', pos: vec(2, 40 * i), maxHp: 1000 }));
    }

    step(sim, 60);

    // They fill successive cells along the muster's side axis (perpendicular to the
    // A→B lane) at the configured spacing — the FIRST reinforcement sits exactly ON
    // the anchor (corner-anchored, not centered) and the next two step off it —
    // rather than piling on the single anchor. Absent capture points the lane
    // defaults to the +x (A→B) convention, so A's side axis is +y. A stacked spawn
    // shoved apart by soft-body separation could never land on this exact set.
    const cells = new Set(
      sim.dots.filter((d) => d.side === 'A').map((d) => `${d.pos.x},${d.pos.y}`),
    );
    expect(cells).toEqual(new Set(['100,0', '100,5', '100,10']));
  });

  it('musters into a two-dimensional grid, wrapping to a new rank rather than one line', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      reinforcementPool: 15,
      respawnDelay: 0,
      spawnA: vec(100, 0),
      spawnGridSpacing: 5,
    });
    // Nine simultaneous deaths: enough that the muster must step back to further
    // ranks (toward the team's rear) once the leading rank fills — so the dots
    // span two dimensions (distinct ranks AND files), a grid, not a single line.
    for (let i = 0; i < 9; i++) {
      sim.addDot(createDot({ id: 2 * i + 1, side: 'A', pos: vec(0, 40 * i), hp: 0.5 }));
      sim.addDot(createDot({ id: 2 * i + 2, side: 'B', pos: vec(2, 40 * i), maxHp: 1000 }));
    }

    step(sim, 60);

    const aDots = sim.dots.filter((d) => d.side === 'A');
    expect(aDots.length).toBe(9);
    // More than one rank and more than one file, with no two dots stacked on a cell,
    // and every rank on the anchor or behind it toward A's rear (−x).
    const cells = new Set(aDots.map((d) => `${d.pos.x},${d.pos.y}`));
    expect(cells.size).toBe(9);
    expect(new Set(aDots.map((d) => d.pos.x)).size).toBeGreaterThan(1);
    expect(new Set(aDots.map((d) => d.pos.y)).size).toBeGreaterThan(1);
    for (const d of aDots) expect(d.pos.x).toBeLessThanOrEqual(100);
  });
});
