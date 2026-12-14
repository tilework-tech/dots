import { describe, expect, it } from 'vitest';
import { generate5cp } from './generate';
import { validateMap, type MapRequirements } from './validate';
import { capturePointsOf, obstaclesOf, spawnZonesOf, type MapData } from './map';
import { footprintBlocksPoint } from './footprint';
import { floodReachable } from './terrain';
import { createObstacle } from './obstacle';
import { catalogueSlots, slotWorldSize, type Theme } from './catalogue';

/** The map requirements a symmetric 1v1 five-control-point (5CP) match imposes. */
const REQ_5CP: MapRequirements = {
  requiredEntityKinds: ['capturePoint'],
  sides: ['A', 'B'],
  requireSymmetry: true,
};

const SEEDS = [1, 2, 3, 42, 100, 9999];

/** The set of world half-extent pairs a theme's blocking catalogue slots can produce. */
function themeHalfSizes(theme: Theme): Set<string> {
  return new Set(
    catalogueSlots()
      .filter((s) => s.theme === theme && s.blocking)
      .map((s) => {
        const { width, height } = slotWorldSize(s);
        return `${width / 2}x${height / 2}`;
      }),
  );
}

/** The rect obstacles of a map, keyed by their world half-extents (`halfWidth x halfHeight`). */
function rectHalfSizeKeys(map: MapData): string[] {
  return obstaclesOf(map)
    .filter((o) => o.footprint.kind === 'rect')
    .map((o) => (o.footprint.kind === 'rect' ? `${o.footprint.halfWidth}x${o.footprint.halfHeight}` : ''));
}

describe('generate5cp', () => {
  it('produces a valid symmetric 5CP map for both themes across many seeds', () => {
    for (const theme of ['freight-yard', 'harbor'] as const) {
      for (const seed of SEEDS) {
        const result = generate5cp({ theme, seed });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(validateMap(result.map, REQ_5CP)).toEqual({ ok: true });
        }
      }
    }
  });

  it('lays out one spawn zone per side', () => {
    const result = generate5cp({ theme: 'freight-yard', seed: 7 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      spawnZonesOf(result.map)
        .map((s) => s.side)
        .sort(),
    ).toEqual(['A', 'B']);
  });

  it('keeps squad-width approaches and a bypass when the direct approaches are blocked', () => {
    for (const theme of ['freight-yard', 'harbor'] as const) {
      for (const seed of [3, 42, 100]) {
        const result = generate5cp({ theme, seed });
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        const points = capturePointsOf(result.map);
        const obstacles = obstaclesOf(result.map);
        const { width, height } = result.map.bounds;
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[i]!.pos;
          const b = points[i + 1]!.pos;
          for (let t = 0; t <= 1; t += 0.02) {
            expect(obstacles.some((o) => footprintBlocksPoint(o.footprint, o.pos,
              a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 3))).toBe(false);
          }
        }
        const blocked = [...obstacles, ...points.slice(1).map((p, i) => createObstacle({
          pos: { x: (p.pos.x + points[i]!.pos.x) / 2, y: (p.pos.y + points[i]!.pos.y) / 2 }, radius: 10,
        }))];
        expect(floodReachable(width, height, blocked,
          [...points, ...spawnZonesOf(result.map)].map((p) => p.pos), 3, 1)).toBe(true);
      }
    }
  });

  it('keeps the capture-point arenas open — no obstacle sits on a control point', () => {
    for (const theme of ['freight-yard', 'harbor'] as const) {
      for (const seed of SEEDS) {
        const result = generate5cp({ theme, seed });
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        const points = capturePointsOf(result.map);
        for (const o of obstaclesOf(result.map)) {
          for (const p of points) {
            expect(footprintBlocksPoint(o.footprint, o.pos, p.pos.x, p.pos.y, p.radius + 1)).toBe(false);
          }
        }
      }
    }
  });

  it('places rectangular obstacles whose sizes all come from the theme catalogue', () => {
    for (const theme of ['freight-yard', 'harbor'] as const) {
      const allowed = themeHalfSizes(theme);
      for (const seed of SEEDS) {
        const result = generate5cp({ theme, seed });
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        const keys = rectHalfSizeKeys(result.map);
        expect(keys.length).toBeGreaterThan(0);
        for (const key of keys) expect(allowed.has(key)).toBe(true);
      }
    }
  });

  it('is deterministic: same theme and seed reproduce the result, a different seed changes it', () => {
    expect(generate5cp({ theme: 'freight-yard', seed: 42 })).toEqual(
      generate5cp({ theme: 'freight-yard', seed: 42 }),
    );
    expect(generate5cp({ theme: 'freight-yard', seed: 1 })).not.toEqual(
      generate5cp({ theme: 'freight-yard', seed: 2 }),
    );
  });

  it('honors a non-default pair of sides', () => {
    const result = generate5cp({ theme: 'freight-yard', seed: 11, sides: ['A', 'C'] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(
      spawnZonesOf(result.map)
        .map((s) => s.side)
        .sort(),
    ).toEqual(['A', 'C']);
  });

  it('rejects sparse candidates and deterministically retries a richer layout', () => {
    const limited = generate5cp({ theme: 'freight-yard', seed: 5, maxAttempts: 1 });
    expect(limited.ok).toBe(false);
    expect(limited.rejected[0]?.code).toBe('sparseTerrain');
    const recovered = generate5cp({ theme: 'freight-yard', seed: 5 });
    expect(recovered.ok).toBe(true);
    expect(recovered.rejected[0]).toEqual(limited.rejected[0]);
    if (recovered.ok) {
      expect(recovered.attempts).toBeGreaterThan(1);
    }
  });

  it('returns a structured failure — never an invalid map — when it cannot generate in budget', () => {
    const result = generate5cp({ theme: 'freight-yard', seed: 1, maxAttempts: 0 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(typeof result.reason).toBe('string');
      expect(result.reason.length).toBeGreaterThan(0);
    }
    expect(generate5cp({ theme: 'freight-yard', seed: 1, maxAttempts: 0 })).toEqual(result);
  });
});
