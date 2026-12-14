import { describe, expect, it } from 'vitest';
import { DIFFICULTIES, parseDifficulty, tierParams } from './difficulty';
import { REJOIN_HP } from './posture';

describe('tierParams', () => {
  it('is strictly monotonic in capability from easy to hard', () => {
    const [easy, medium, hard] = DIFFICULTIES.map(tierParams);
    // Faster reactions: cadence strictly decreases.
    expect(easy!.cadence).toBeGreaterThan(medium!.cadence);
    expect(medium!.cadence).toBeGreaterThan(hard!.cadence);
    // More disciplined commitment: the force ratio demanded before a wave launches rises.
    expect(easy!.attackMargin).toBeLessThan(medium!.attackMargin);
    expect(medium!.attackMargin).toBeLessThan(hard!.attackMargin);
    // Preserves its force: the ratio at which a losing wave pulls back to heal rises.
    expect(easy!.retreatMargin).toBeLessThan(medium!.retreatMargin);
    expect(medium!.retreatMargin).toBeLessThan(hard!.retreatMargin);
    // Re-decides sooner: the minimum dwell between posture changes falls.
    expect(easy!.minCommit).toBeGreaterThan(medium!.minCommit);
    expect(medium!.minCommit).toBeGreaterThan(hard!.minCommit);
    // Preserves its dots: the health at which a dot in a foe's reach rotates out to heal rises.
    expect(easy!.rotateBelow).toBeLessThan(medium!.rotateBelow);
    expect(medium!.rotateBelow).toBeLessThan(hard!.rotateBelow);
  });

  it('keeps every tier inside a usable Schmitt band (retreat strictly below launch)', () => {
    for (const tier of DIFFICULTIES) {
      const p = tierParams(tier);
      expect(p.retreatMargin).toBeLessThan(p.attackMargin);
      expect(p.retreatMargin).toBeGreaterThanOrEqual(0);
    }
  });

  it('rotates a dot out strictly below the health it rejoins at (the per-dot band)', () => {
    for (const tier of DIFFICULTIES) {
      const p = tierParams(tier);
      expect(p.rotateBelow).toBeGreaterThanOrEqual(0);
      expect(p.rotateBelow).toBeLessThan(REJOIN_HP);
    }
  });
});

describe('parseDifficulty', () => {
  it('accepts each named tier', () => {
    expect(parseDifficulty('easy')).toBe('easy');
    expect(parseDifficulty('medium')).toBe('medium');
    expect(parseDifficulty('hard')).toBe('hard');
  });

  it('falls back to the medium default for unknown, empty, or missing input', () => {
    expect(parseDifficulty('impossible')).toBe('medium');
    expect(parseDifficulty('')).toBe('medium');
    expect(parseDifficulty(null)).toBe('medium');
  });
});
