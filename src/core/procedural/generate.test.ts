import { describe, expect, it } from 'vitest';
import { buildMatchDefinition } from '../../app/setup';
import { AUTHORED_MODES, authoredMap } from '../authored-maps';
import { footprintBlocksPoint } from '../footprint';
import { obstaclesOf, payloadsOf } from '../map';
import { payloadPosition } from '../payload';
import { validateMap } from '../validate';
import { measureDensity, measureRoutes } from './density';
import { isProceduralMap, proceduralMap } from './generate';

const SEEDS = [1, 2, 3, 4];

describe('procedural skirmish maps', () => {
  it('make the identical map from the same seed and a different one from another', () => {
    const a = proceduralMap('koth', 42);
    expect(JSON.stringify(proceduralMap('koth', 42))).toBe(JSON.stringify(a));
    expect(JSON.stringify(proceduralMap('koth', 43))).not.toBe(JSON.stringify(a));
  });

  it('are told apart from the fixed maps', () => {
    expect(isProceduralMap(proceduralMap('ctf', 5))).toBe(true);
    expect(isProceduralMap(authoredMap('ctf', 0)!)).toBe(false);
  });

  it.each(SEEDS)('attack-defend seed %i provides alternate approaches through defended chokes', seed => {
    const map = proceduralMap('attack-defend', seed);
    expect(validateMap(map, { requiredEntityKinds: ['capturePoint'], sides: ['A', 'B'], requireSymmetry: false })).toEqual({ ok: true });
    const lanes = measureRoutes(map);
    expect(lanes.length).toBeGreaterThan(0);
    for (const lane of lanes) {
      expect(lane.routes).toBeGreaterThanOrEqual(2);
      expect(lane.chokes).toBeGreaterThanOrEqual(1);
    }
  });

  describe.each(AUTHORED_MODES.filter(m => m !== 'attack-defend'))('%s', (modeId) => {
    it.each(SEEDS)('seed %i builds a valid match with the mode’s symmetry', (seed) => {
      const map = proceduralMap(modeId, seed);
      expect(map.symmetry).toBe(modeId === 'escort' ? 'none' : 'rot180');
      const built = buildMatchDefinition({ modeId, map, seed, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' });
      if (!built.ok) throw new Error(built.reason);
      expect(validateMap(map, { requiredEntityKinds: [], sides: ['A', 'B'], requireSymmetry: modeId !== 'escort' })).toEqual({ ok: true });
    });

    it.each(SEEDS)('seed %i gives every base two routes and two chokes to each contested objective', (seed) => {
      const pairs = measureRoutes(proceduralMap(modeId, seed));
      expect(pairs.length).toBeGreaterThan(0);
      for (const p of pairs) {
        expect(p.routes, `${p.side}→${p.objective} routes`).toBeGreaterThanOrEqual(2);
        expect(p.chokes, `${p.side}→${p.objective} chokes`).toBeGreaterThanOrEqual(2);
      }
    });
  });

  it('are far denser than the fixed maps', () => {
    const fixed = AUTHORED_MODES.map((m) => measureDensity(authoredMap(m, 0)!));
    const proc = AUTHORED_MODES.map((m) => measureDensity(proceduralMap(m, 1)));
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(proc.map((d) => d.terrain))).toBeGreaterThan(2 * mean(fixed.map((d) => d.terrain)));
    expect(mean(proc.map((d) => d.sightline))).toBeLessThan(mean(fixed.map((d) => d.sightline)));
    for (const d of proc) expect(d.cover + d.height + d.slow).toBeGreaterThan(0.05);
  });

  it.each(['normal', 'large', 'huge'] as const)('keeps the whole %s escort contact lane clear', (size) => {
    for (const seed of [...SEEDS, 9]) {
      const map = proceduralMap('escort', seed, size);
      for (const cart of payloadsOf(map)) {
        for (let i = 0; i <= 400; i++) {
          const p = payloadPosition(cart.path, i / 400);
          expect(obstaclesOf(map).filter((o) => footprintBlocksPoint(o.footprint, o.pos, p.x, p.y, cart.radius)).map((o) => o.id)).toEqual([]);
        }
      }
    }
  });
});
