/**
 * A seeded pseudo-random number generator for the simulation core.
 *
 * The core forbids `Math.random` / `Date.now` (the determinism contract future
 * lockstep networking relies on), so any randomness — procedural terrain, for
 * now — must come from a seeded PRNG whose state is part of world state. This is
 * mulberry32 (bryc): its entire state is a single 32-bit integer, and each draw
 * *advances* the state before deriving the output, so the state integer fully
 * determines the rest of the stream. Snapshot `state` and later build a new
 * `Rng` from it to resume the identical sequence.
 *
 * Determinism is bit-identical across JS engines because the update uses only
 * exactly-specified integer operations (`| 0`, `>>> 0`, `Math.imul`); `range`
 * uses only IEEE-754 `+`/`*`. No transcendentals are involved.
 */

export class Rng {
  /**
   * The generator's current 32-bit state. Reading it is side-effect free;
   * snapshot it and pass it to a new `Rng` to reproduce the continuing stream.
   */
  state: number;

  constructor(seed: number) {
    this.state = seed | 0;
  }

  /** Next float in the half-open range `[0, 1)`. Advances the state. */
  next(): number {
    const a = (this.state + 0x6d2b79f5) | 0;
    this.state = a;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Next float in the half-open range `[min, max)`. Advances the state. */
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}
