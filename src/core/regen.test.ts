import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { vec } from './vec2';

const DT = 1 / 60;

function step(sim: Simulation, n: number): void {
  for (let i = 0; i < n; i++) sim.step(DT);
}

describe('Simulation regen (out-of-combat healing)', () => {
  it('heals a wounded dot that has stayed out of combat past the delay', () => {
    // Lone wounded dot: nobody to fight, so it is out of combat every step.
    const sim = new Simulation({ regenPerSecond: 1, regenDelay: 1 });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }),
    );

    // 4s total: ~1s waiting out the delay, then ~3s of regen at 1 HP/s.
    step(sim, 240);

    expect(a.hp).toBeGreaterThan(2); // it actually healed
    expect(a.hp).toBeCloseTo(5, 1); // 2 + ~3 HP, well under the 7 HP cap
  });

  it('does not heal before the out-of-combat delay elapses', () => {
    const sim = new Simulation({ regenPerSecond: 1, regenDelay: 1 });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }),
    );

    // ~0.83s < the 1s delay: the regen timer has not crossed the threshold yet.
    step(sim, 50);

    expect(a.hp).toBe(2); // untouched
  });

  it('never heals above maxHp (regen is clamped)', () => {
    // Fast regen, no delay, but the dot is already almost full.
    const sim = new Simulation({ regenPerSecond: 100, regenDelay: 0 });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 6.9 }),
    );

    step(sim, 60);

    expect(a.hp).toBe(7); // clamped exactly to maxHp, never overshoots
  });

  it('does not regen while a dot is in combat, even with zero delay', () => {
    // regenDelay 0 means regen would fire immediately if the dot were out of
    // combat, so this isolates the "in combat suppresses regen" rule.
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      regenPerSecond: 1,
      regenDelay: 0,
    });
    // A is wounded and pinned in contact with a nigh-immortal enemy (centers a
    // diameter apart => edges touch).
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 3 }),
    );
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), maxHp: 1000 }));

    step(sim, 60);

    // Pure damage: 3 - 2 HP/s * 1s = 1. If regen leaked through it would be ~2
    // (net -1/s), so ~1 proves healing was fully suppressed while fighting.
    expect(a.hp).toBeCloseTo(1, 5);
  });

  it('resumes regen only after the full delay once a dot leaves combat', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      regenPerSecond: 1,
      regenDelay: 1,
    });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 3 }),
    );
    // A frail enemy that A finishes off in a fraction of a second.
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 0.2 }));

    // The enemy dies after ~7 steps; afterward A is out of combat. Capture its
    // post-fight health (A took ~0.23 HP of damage => ~2.77).
    step(sim, 10);
    expect(sim.dots.map((d) => d.id)).toEqual([1]); // enemy gone
    const hpAfterCombat = a.hp;
    expect(hpAfterCombat).toBeLessThan(3); // A took some damage while fighting

    // Still within the delay window since combat ended: no healing yet.
    step(sim, 50); // total 60 => ~0.9s out of combat < 1s delay
    expect(a.hp).toBe(hpAfterCombat);

    // Well past the delay: A is healing again (regen resumed ~1.9 HP by now).
    step(sim, 120); // total 180 => ~2.9s out of combat
    expect(a.hp).toBeGreaterThan(hpAfterCombat + 1);
    expect(a.hp).toBeLessThan(5);
  });

  it('resets the timer when a healing dot is re-engaged, forcing it to wait the full delay again', () => {
    const sim = new Simulation({
      attackDamagePerSecond: 2,
      contactRange: 0.1,
      regenPerSecond: 1,
      regenDelay: 1,
    });
    const a = sim.addDot(
      createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }),
    );

    // Alone and out of combat long enough to be actively healing (timer well
    // past the delay by now).
    step(sim, 120); // 2s => ~1s of regen already banked
    const hpHealed = a.hp;
    expect(hpHealed).toBeGreaterThan(2);

    // A frail enemy engages A and is finished off almost immediately. While it
    // lives, A is in combat, which must reset A's (large) regen timer to zero.
    sim.addDot(createDot({ id: 2, side: 'B', pos: vec(2, 0), hp: 0.2 }));
    step(sim, 10);
    expect(sim.dots.map((d) => d.id)).toEqual([1]); // enemy gone
    const hpReengaged = a.hp;
    expect(hpReengaged).toBeLessThan(hpHealed); // the scuffle cost A some HP

    // Because that combat reset the timer, A must wait the WHOLE delay again
    // despite having healed before — no healing within the delay window.
    step(sim, 50); // ~0.83s out of combat < 1s delay
    expect(a.hp).toBe(hpReengaged);

    // Past the fresh delay, healing resumes.
    step(sim, 120);
    expect(a.hp).toBeGreaterThan(hpReengaged);
  });

  it('produces identical results across two independent runs that include regen', () => {
    function build(): Simulation {
      const sim = new Simulation({ regenPerSecond: 1, regenDelay: 0.5 });
      // Two wounded dots far apart: both out of combat, both regenerating.
      sim.addDot(createDot({ id: 1, side: 'A', pos: vec(0, 0), maxHp: 7, hp: 2 }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: vec(50, 0), maxHp: 7, hp: 3 }));
      return sim;
    }

    const s1 = build();
    const s2 = build();
    step(s1, 120);
    step(s2, 120);

    // Guard against a degenerate no-op: regen must have actually run and left a
    // fractional (un-clamped) value, so the equality check is meaningful.
    expect(s1.dots[0]!.hp).toBeGreaterThan(2);
    expect(s1.dots[0]!.hp).toBeLessThan(7);

    for (let i = 0; i < s1.dots.length; i++) {
      expect(s1.dots[i]!.hp).toBe(s2.dots[i]!.hp);
      expect(s1.dots[i]!.pos.x).toBe(s2.dots[i]!.pos.x);
      expect(s1.dots[i]!.pos.y).toBe(s2.dots[i]!.pos.y);
    }
  });
});
