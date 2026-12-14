import { describe, expect, it } from 'vitest';

import { createDot } from '../core/dot';
import { DEFAULT_TUNING, Simulation } from '../core/index';
import type { MapData, Side, Tuning } from '../core/index';
import { distance, vec } from '../core/vec2';
import { LockstepSession } from '../net/lockstep';
import { kothMode } from '../modes/koth';
import { AiController } from './controller';
import { SinglePlayerDriver } from './driver';

/**
 * Closed-loop behavior tests for the AI planning over a mode-supplied objective list
 * in a non-linear (single central hill) King-of-the-Hill layout. Each drives the real
 * `Simulation` + `SinglePlayerDriver` + `LockstepSession` rails and asserts only what a
 * player would observe — the AI takes the hill and then keeps its force massed on it
 * (holds) rather than stranding its army once it owns the point. The AI's planning
 * interior is a black box: no test inspects goals, postures, or objective lists.
 */

const DT = 1 / 60;
const SIDES: Side[] = [
  { id: 'A', color: '#3b82f6' },
  { id: 'B', color: '#ef4444' },
];
/** koth.buildRuleset ignores the map; a minimal one is enough to compile the ruleset. */
const MAP: MapData = { version: 1, bounds: { width: 200, height: 200 }, symmetry: 'none', entities: [] };

function tuning(): Tuning {
  return { ...DEFAULT_TUNING, reinforcementPool: 0 };
}

/**
 * A KOTH sim + driver: one central hill preset to `owner`, B's (AI) army seeded at
 * `armyX`. When `enemyX` is given, a small A (human) force is seeded there for the
 * caller to script onto the hill as a contest.
 */
function buildKoth(
  owner: 'A' | 'B' | null,
  armyX: number,
  enemyX?: number,
): { sim: Simulation; driver: SinglePlayerDriver } {
  const sim = new Simulation({
    sides: ['A', 'B'],
    capturePoints: [{ id: 'hill', pos: vec(0, 0), radius: 10, owner }],
    ruleset: kothMode.buildRuleset(SIDES, MAP, tuning()),
    reinforcementPool: 0,
  });
  let id = 1;
  for (let i = 0; i < 8; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    sim.addDot(createDot({ id: id++, side: 'B', pos: vec(armyX + col * 2.2, (row - 1) * 2.2), target: null }));
  }
  if (enemyX !== undefined) {
    for (let i = 0; i < 3; i++) {
      sim.addDot(createDot({ id: id++, side: 'A', pos: vec(enemyX, (i - 1) * 2.2), target: null }));
    }
  }
  const session = new LockstepSession({ localPlayer: 'A' });
  const controller = new AiController('B', { difficulty: 'hard', objectivesFor: kothMode.objectivesFor });
  return { sim, driver: new SinglePlayerDriver(session, controller) };
}

function livingB(sim: Simulation): number {
  return sim.dots.filter((d) => d.side === 'B' && d.hp > 0).length;
}

function bDotsWithin(sim: Simulation, centre: { x: number; y: number }, radius: number): number {
  return sim.dots.filter((d) => d.side === 'B' && d.hp > 0 && distance(d.pos, centre) <= radius).length;
}

describe('AI objective planning — King of the Hill', () => {
  it('drives its army onto a neutral hill and captures it (take)', () => {
    const { sim, driver } = buildKoth(null, 20);

    for (let t = 0; t < 2000 && sim.capturePoints[0]!.owner !== 'B'; t++) driver.runFrame(sim, DT, 1);

    expect(sim.capturePoints[0]!.owner).toBe('B');
  });

  it('garrisons a hill it already owns instead of stranding its army off the point (hold)', () => {
    // B owns the hill, but its army starts well off it while a small A force marches onto
    // the point. The linear-lane brain would see "I own every point" and go idle, leaving
    // the army stranded at x=35 and the hill undefended (A walks on and flips it). Planning
    // over the mode's `hold` objective must instead mass B's force back onto the hill and
    // keep it — so ownership stays B *because* B is present, not because nothing contests.
    const { sim, driver } = buildKoth('B', 35, -70);
    driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [vec(0, 0)] });

    for (let t = 0; t < 2000; t++) driver.runFrame(sim, DT, 1);

    const living = livingB(sim);
    // Within two hill-radii of the centre = massed on the point, not stranded at spawn.
    const onHill = bDotsWithin(sim, vec(0, 0), 20);
    expect(living).toBeGreaterThan(0);
    expect(onHill).toBeGreaterThanOrEqual(Math.ceil(living * 0.75));
    expect(sim.capturePoints[0]!.owner).toBe('B');
  });

  it('plans the hold deterministically (two identical runs match dot-for-dot)', () => {
    const run = (): string => {
      const { sim, driver } = buildKoth('B', 40);
      for (let t = 0; t < 800; t++) driver.runFrame(sim, DT, 1);
      return sim.dots
        .filter((d) => d.side === 'B')
        .map((d) => `${d.id}:${String(d.pos.x)}:${String(d.pos.y)}:${String(d.hp)}`)
        .join('|');
    };

    expect(run()).toBe(run());
  });
});
