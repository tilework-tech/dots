import { describe, expect, it } from 'vitest';
import { linearCpMatchDefinition } from '../core/matchdef';
import { runArena } from './arena';

describe('runArena (headless AI vs AI)', () => {
  it('runs two live controllers on a generated map without a lockstep stall', () => {
    const def = linearCpMatchDefinition({ seed: 7 });
    const { sim, ticks } = runArena({ def, tiers: { A: 'hard', B: 'easy' }, maxTicks: 1200 });

    // Either every tick executed or the match resolved early — never a stall.
    expect(sim.getMatchResult() !== null || ticks === 1200).toBe(true);
    // Both sides actually played: each army has dots past its own inner point, out toward MID.
    const [, innerA, , innerB] = sim.capturePoints;
    expect(sim.dots.some((d) => d.side === 'A' && d.pos.x > innerA!.pos.x + innerA!.radius)).toBe(true);
    expect(sim.dots.some((d) => d.side === 'B' && d.pos.x < innerB!.pos.x - innerB!.radius)).toBe(true);
  });

  it('is bit-identical across two runs of the same seed and tiers', () => {
    const a = runArena({ def: linearCpMatchDefinition({ seed: 11 }), tiers: { A: 'medium', B: 'hard' }, maxTicks: 900 });
    const b = runArena({ def: linearCpMatchDefinition({ seed: 11 }), tiers: { A: 'medium', B: 'hard' }, maxTicks: 900 });

    expect(a.ticks).toBe(b.ticks);
    expect(a.sim.dots.map((d) => d.id)).toEqual(b.sim.dots.map((d) => d.id));
    for (const da of a.sim.dots) {
      const db = b.sim.dots.find((d) => d.id === da.id)!;
      expect(da.pos.x).toBe(db.pos.x);
      expect(da.pos.y).toBe(db.pos.y);
      expect(da.hp).toBe(db.hp);
    }
    expect(a.sim.capturePoints.map((p) => p.owner)).toEqual(b.sim.capturePoints.map((p) => p.owner));
  });
});
