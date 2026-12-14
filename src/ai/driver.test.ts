import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import { createDot } from '../core/dot';
import type { SideId } from '../core/matchdef';
import { generateLayout } from '../core/terrain';
import { vec } from '../core/vec2';
import { LockstepSession } from '../net/lockstep';
import { AiController } from './controller';
import type { Difficulty } from './difficulty';
import { SinglePlayerDriver } from './driver';

const DT = 1 / 60;

/** Five capture points spaced 20 apart on the x-axis with the given owners. */
function fivePoints(owners: readonly (SideId | null)[]) {
  return owners.map((owner, k) => ({ pos: vec(k * 20, 0), radius: 8, owner }));
}

/** Seed `count` holding (target-less) dots for `team` in a column at `x`. */
function seedColumn(sim: Simulation, id: { next: number }, team: SideId, count: number, x: number): void {
  for (let i = 0; i < count; i++) {
    sim.addDot(createDot({ id: id.next++, side: team, pos: vec(x, (i - (count - 1) / 2) * 2.2) }));
  }
}

/**
 * A B-favoured local match: A owns its near side (indices 0, 1) but keeps its
 * small passive garrison *off* the capture lane (it never defends the points);
 * B owns the far side with a large army. No obstacles, permanent death.
 *
 * The garrison is deliberately kept off the objectives: under the
 * contested-point-freeze rule (spec §"no capture while an enemy is on the
 * point") a passive defender parked *on* a point could only be dislodged by
 * hunting it off there. These driver tests exercise the drive-and-capture loop
 * against an opponent that abandons its points — B wins by capturing the
 * abandoned line. The assertions below only require the match to resolve in
 * B's favour.
 */
function buildMatch(difficulty?: Difficulty): { sim: Simulation; driver: SinglePlayerDriver } {
  const sim = new Simulation({
    capturePoints: fivePoints(['A', 'A', null, 'B', 'B']),
    captureRate: 0.2,
  });
  const id = { next: 1 };
  // Passive A garrison mustered off the lane (y = 40, clear of every arena).
  for (let i = 0; i < 3; i++) {
    sim.addDot(createDot({ id: id.next++, side: 'A', pos: vec(0, 40 + i * 2.2) }));
  }
  seedColumn(sim, id, 'B', 15, 60); // B's mass in its own territory
  const session = new LockstepSession({ localPlayer: 'A' });
  const controller = new AiController('B', { cadence: 1, difficulty });
  return { sim, driver: new SinglePlayerDriver(session, controller) };
}

/** Step the driver until the match resolves or the tick budget runs out. */
function runToEnd(sim: Simulation, driver: SinglePlayerDriver, budget: number): void {
  for (let t = 0; t < budget && sim.getMatchResult() === null; t++) {
    driver.runFrame(sim, DT, 1);
  }
}

describe('SinglePlayerDriver', () => {
  it('lets the AI beat a passive opponent, resolving the match', () => {
    const { sim, driver } = buildMatch();

    runToEnd(sim, driver, 8000);

    expect(sim.getMatchResult()).not.toBeNull();
    expect(sim.getMatchResult()!.winner).toBe('B');
  });

  it('still resolves with the hard tier (flank + reserves) against a passive opponent', () => {
    const { sim, driver } = buildMatch('hard');

    runToEnd(sim, driver, 8000);

    expect(sim.getMatchResult()).not.toBeNull();
    expect(sim.getMatchResult()!.winner).toBe('B');
  });

  it('drives a full generated-map match without stalling', () => {
    // The `?solo` path: a real procedural layout with obstacles and a nav grid, so
    // the AI's emitted orders are routed around cover inside the lockstep drain.
    const layout = generateLayout({ seed: 12345 });
    const sim = new Simulation({
      capturePoints: layout.capturePoints,
      obstacles: layout.obstacles,
      world: { width: layout.width, height: layout.height },
      reinforcementPool: 40,
      respawnDelay: 3,
      captureRate: 0.15,
    });
    const mid = layout.capturePoints[2]!.pos;
    const id = { next: 1 };
    for (const [team, base] of [['A', layout.capturePoints[0]!.pos], ['B', layout.capturePoints[4]!.pos]] as const) {
      for (let i = 0; i < 12; i++) {
        sim.addDot(createDot({ id: id.next++, side: team, pos: vec(base.x, base.y + (i - 5.5) * 2.2), target: mid }));
      }
    }
    const session = new LockstepSession({ localPlayer: 'A' });
    const driver = new SinglePlayerDriver(session, new AiController('B'));

    const TICKS = 1800; // 30 s at 60 Hz
    let executed = 0;
    let reachedMid = false;
    for (let t = 0; t < TICKS; t++) {
      executed += driver.runFrame(sim, DT, 1);
      reachedMid ||= sim.dots.some((d) => d.side === 'B' && d.pos.x <= layout.width / 2 + 5);
    }

    // Never stalled: every tick advanced (a missing turn would have returned 0).
    expect(executed).toBe(TICKS);
    // The AI drove B across the obstacle map into the contest at MID.
    expect(reachedMid).toBe(true);
  });

  it('produces a bit-identical match across two runs (determinism)', () => {
    const a = buildMatch();
    const b = buildMatch();
    // Same scripted human order in both runs.
    a.driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [vec(20, 0)] });
    b.driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [vec(20, 0)] });

    const STEPS = 600;
    for (let t = 0; t < STEPS; t++) {
      a.driver.runFrame(a.sim, DT, 1);
      b.driver.runFrame(b.sim, DT, 1);
    }

    // Non-vacuity: B's army actually advanced from its start column (x = 60).
    expect(a.sim.dots.some((d) => d.side === 'B' && d.pos.x < 55)).toBe(true);

    expect(a.sim.dots.map((d) => d.id)).toEqual(b.sim.dots.map((d) => d.id));
    for (const da of a.sim.dots) {
      const db = b.sim.dots.find((d) => d.id === da.id)!;
      expect(da.pos.x).toBe(db.pos.x);
      expect(da.pos.y).toBe(db.pos.y);
      expect(da.vel.x).toBe(db.vel.x);
      expect(da.vel.y).toBe(db.vel.y);
      expect(da.hp).toBe(db.hp);
      expect(da.target).toEqual(db.target);
    }
    for (let k = 0; k < a.sim.capturePoints.length; k++) {
      expect(a.sim.capturePoints[k]!.captureProgress).toBe(b.sim.capturePoints[k]!.captureProgress);
      expect(a.sim.capturePoints[k]!.capturingSide).toBe(b.sim.capturePoints[k]!.capturingSide);
      expect(a.sim.capturePoints[k]!.owner).toBe(b.sim.capturePoints[k]!.owner);
    }
  });
});
