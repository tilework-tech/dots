import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';

/**
 * Slice B — the N-side ground-out. A behavior test at the sim's public boundary
 * (`step()` + read-only getters): an eliminated side drops while the rest fight
 * on, and the last side standing wins by ground-out. (Side-keyed combat itself —
 * same-side dots never fight, opposing sides trade damage — lives in
 * combat.test.ts.)
 */

/**
 * Drive a side out of the match: kill its living dots and step until it has no
 * living dot, no reinforcement pool, and no pending respawn (a bounded loop so a
 * regression can't spin forever).
 */
function eliminate(sim: Simulation, side: string): void {
  for (let i = 0; i < 50; i++) {
    for (const d of sim.dots) if (d.side === side) d.hp = 0;
    sim.step(0.1);
    if (sim.getMatchResult() !== null) return;
    const living = sim.dots.some((d) => d.side === side);
    if (!living && sim.getPool(side) === 0 && sim.getPendingRespawns(side) === 0) return;
  }
}

describe('N-side ground-out', () => {
  it('drops an eliminated side while the rest fight on, and the last side standing wins', () => {
    const sim = new Simulation({
      sides: ['A', 'B', 'C'],
      reinforcementPool: 1,
      respawnDelay: 0,
      // A single capture point far from every dot keeps match resolution active
      // (no map ⇒ no match) without any dot ever contesting it.
      capturePoints: [{ pos: { x: 100, y: 100 }, radius: 5 }],
    });
    // Three lone dots, mutually distant and far from the point: no combat, no
    // capture — the only way the match resolves is by ground-out.
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 } }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 0, y: 40 } }));
    sim.addDot(createDot({ id: 3, side: 'C', pos: { x: 0, y: 80 } }));

    // C is wiped out, but A and B remain — the match keeps going.
    eliminate(sim, 'C');
    expect(sim.getMatchResult()).toBeNull();

    // B is wiped out too — now only A is left standing, so A wins by ground-out.
    eliminate(sim, 'B');
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'groundOut' });
  });
});
