import { describe, expect, it } from 'vitest';
import { validateMap } from './validate';
import type { MapRequirements } from './validate';
import type { MapData } from './map';
import { createCapturePoint, type CapturePoint } from './capture';
import { createObstacle, type Obstacle } from './obstacle';
import { rectFootprint } from './footprint';
import { createFlag } from './flag';
import type { Entity, SpawnZone } from './entities';
import { normalize, vec } from './vec2';

// A capture-point entity, built through the factory so its clock/rule defaults
// match the real sim; `extra` overrides rule fields the validator inspects.
function cp(
  id: string,
  x: number,
  y: number,
  extra: { radius?: number; owner?: string | null; requires?: Record<string, string[]> } = {},
): CapturePoint {
  return createCapturePoint({
    id,
    pos: vec(x, y),
    radius: extra.radius ?? 3,
    owner: extra.owner ?? null,
    requires: extra.requires,
  });
}

function obstacle(id: string, x: number, y: number, radius: number): Obstacle {
  return createObstacle({ id, pos: vec(x, y), radius });
}

function rectObstacle(
  id: string,
  x: number,
  y: number,
  halfWidth: number,
  halfHeight: number,
  axis = vec(1, 0),
): Obstacle {
  return createObstacle({ id, pos: vec(x, y), footprint: rectFootprint(halfWidth, halfHeight, axis) });
}

function spawn(id: string, x: number, y: number, side: string, radius = 3): SpawnZone {
  return { kind: 'spawnZone', id, pos: vec(x, y), radius, side };
}

/**
 * A connected, rot180-symmetric linear map: five arenas on the centerline of a
 * 100x20 field, one spawn zone per side at the two base ends, and a symmetric
 * pair of edge obstacles that never touch the y=10 corridor. Passes every check.
 */
function goodMap(entities: Entity[] = []): MapData {
  return {
    version: 1,
    bounds: { width: 100, height: 20 },
    symmetry: 'rot180',
    entities: [
      cp('cp0', 10, 10, { owner: 'A' }),
      cp('cp1', 30, 10, { owner: 'A' }),
      cp('cp2', 50, 10, { owner: null }),
      cp('cp3', 70, 10, { owner: 'B' }),
      cp('cp4', 90, 10, { owner: 'B' }),
      spawn('szA', 10, 10, 'A'),
      spawn('szB', 90, 10, 'B'),
      obstacle('o0', 40, 2, 1.5),
      obstacle('o1', 60, 18, 1.5), // rot180 of o0 about (50,10)
      ...entities,
    ],
  };
}

const LINEAR_REQ: MapRequirements = {
  requiredEntityKinds: ['capturePoint', 'spawnZone'],
  sides: ['A', 'B'],
  requireSymmetry: true,
};

describe('validateMap — mode compatibility', () => {
  it('accepts a connected, symmetric, mode-compatible map', () => {
    expect(validateMap(goodMap(), LINEAR_REQ).ok).toBe(true);
  });

  it('rejects a map missing a required entity kind', () => {
    // An escort-style mode needs a payload the linear map does not provide.
    const result = validateMap(goodMap(), {
      requiredEntityKinds: ['payload'],
      sides: ['A', 'B'],
      requireSymmetry: false,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('missingEntityKind');
    // The verdict carries a human-readable reason the lobby can surface (spec §6).
    expect(result.ok ? 0 : result.reason.length).toBeGreaterThan(0);
  });

  it('rejects a map that leaves a declared side without a spawn zone', () => {
    const noB: MapData = {
      ...goodMap(),
      entities: goodMap().entities.filter((e) => e.id !== 'szB'),
    };
    const result = validateMap(noB, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('sideMismatch');
  });

  it('rejects a map with a spawn zone for a side outside the layout', () => {
    const result = validateMap(goodMap([spawn('szC', 50, 10, 'C')]), {
      ...LINEAR_REQ,
      requireSymmetry: false,
    });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('sideMismatch');
  });
});

describe('validateMap — capture requires graph', () => {
  it('rejects a cycle in the capture prerequisites', () => {
    const cyclic = goodMap();
    cyclic.entities = cyclic.entities.map((e) =>
      e.id === 'cp1'
        ? cp('cp1', 30, 10, { owner: 'A', requires: { A: ['cp3'] } })
        : e.id === 'cp3'
          ? cp('cp3', 70, 10, { owner: 'B', requires: { A: ['cp1'] } })
          : e,
    );
    const result = validateMap(cyclic, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('requiresCycle');
  });

  it('accepts a self-referential prerequisite (the independent-point sentinel)', () => {
    const koth = goodMap();
    koth.entities = koth.entities.map((e) =>
      e.id === 'cp2' ? cp('cp2', 50, 10, { requires: { A: ['cp2'], B: ['cp2'] } }) : e,
    );
    expect(validateMap(koth, { ...LINEAR_REQ, requireSymmetry: false }).ok).toBe(true);
  });

  it('accepts a mirrored linear order that is acyclic within each side', () => {
    // Side A advances cp0->cp1; side B advances cp1->cp0. Each side's graph is a
    // chain (acyclic); only merging the two sides would spuriously form a cycle.
    const mirrored = goodMap();
    mirrored.entities = mirrored.entities.map((e) =>
      e.id === 'cp0'
        ? cp('cp0', 10, 10, { owner: 'A', requires: { B: ['cp1'] } })
        : e.id === 'cp1'
          ? cp('cp1', 30, 10, { owner: 'A', requires: { A: ['cp0'] } })
          : e,
    );
    expect(validateMap(mirrored, { ...LINEAR_REQ, requireSymmetry: false }).ok).toBe(true);
  });

  it('rejects two capture points sharing an id', () => {
    const dup = goodMap([cp('cp0', 15, 10, { owner: 'A' })]);
    const result = validateMap(dup, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('duplicateId');
  });

  it('rejects a prerequisite naming a nonexistent point', () => {
    const dangling = goodMap();
    dangling.entities = dangling.entities.map((e) =>
      e.id === 'cp1' ? cp('cp1', 30, 10, { owner: 'A', requires: { A: ['nope'] } }) : e,
    );
    const result = validateMap(dangling, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('requiresDangling');
  });
});

describe('validateMap — reachability', () => {
  it('rejects a map whose obstacles seal off an arena', () => {
    // A wall across the full height between cp1 (x=30) and cp2 (x=50).
    const sealed = goodMap([
      obstacle('w0', 40, 5, 6),
      obstacle('w1', 40, 15, 6),
    ]);
    const result = validateMap(sealed, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('unreachable');
  });

  it('rejects a map with a non-capture-point objective sitting inside an obstacle', () => {
    // A flag whose home rests inside cover: a required position, but not free.
    const withFlag = goodMap([
      obstacle('cover', 50, 5, 3),
      createFlag({ id: 'flagA', home: vec(50, 5), side: 'A', goalRegionId: 'base' }),
    ]);
    const result = validateMap(withFlag, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('unreachable');
  });

  it('rejects an open corridor narrower than a dot, and accepts it once widened', () => {
    // A 1.5-wide gate between two obstacles at x=40 — open, but a full dot
    // (diameter 2) cannot squeeze it; a small enough unit can.
    const gated = goodMap([
      obstacle('g0', 40, 4.25, 5), // rim at y = 9.25
      obstacle('g1', 40, 15.75, 5), // rim at y = 10.75 -> gap [9.25,10.75], width 1.5
    ]);
    const tooNarrow = validateMap(gated, { ...LINEAR_REQ, requireSymmetry: false });
    expect(tooNarrow.ok).toBe(false);
    expect(tooNarrow.ok ? '' : tooNarrow.code).toBe('unreachable');

    const smallUnit = validateMap(gated, {
      ...LINEAR_REQ,
      requireSymmetry: false,
      dotRadius: 0.3,
    });
    expect(smallUnit.ok).toBe(true);
  });

  it('rejects a map whose rectangular obstacle seals the corridor', () => {
    // A tall, thin rect at x=40 spanning y=[1,19]; the 1-wide margins at each edge
    // are impassable to a diameter-2 dot, sealing cp1 (x=30) from cp2 (x=50).
    const sealed = goodMap([rectObstacle('wall', 40, 10, 1, 9)]);
    const result = validateMap(sealed, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('unreachable');
  });

  it('accepts a rotated rectangular obstacle that leaves the corridor open', () => {
    // A long thin rect angled off the y=10 corridor, near the y=0 edge.
    const open = goodMap([rectObstacle('bar', 40, 4, 3, 1, normalize(vec(1, 1)))]);
    const result = validateMap(open, { ...LINEAR_REQ, requireSymmetry: false });
    expect(result.ok).toBe(true);
  });
});

describe('validateMap — symmetry (only when the mode demands it)', () => {
  it('rejects a map whose entities break the declared symmetry', () => {
    // Move one edge obstacle off its rot180 counterpart (still clear of the
    // corridor, so reachability is unaffected — symmetry is the only failure).
    const skewed = goodMap();
    skewed.entities = skewed.entities.map((e) =>
      e.id === 'o0' ? obstacle('o0', 40, 4, 1.5) : e,
    );
    const result = validateMap(skewed, LINEAR_REQ);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('asymmetric');

    // The very same map passes for an asymmetric mode.
    expect(validateMap(skewed, { ...LINEAR_REQ, requireSymmetry: false }).ok).toBe(true);
  });

  it('rejects a symmetric-mode map that declares no symmetry', () => {
    const result = validateMap({ ...goodMap(), symmetry: 'none' }, LINEAR_REQ);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('symmetryDeclaration');
  });

  it('verifies mirror-axis symmetry: a mirrored map passes, a skewed one is asymmetric', () => {
    // Entities reflected across the vertical center axis (x = 50); obstacles are
    // a mirror pair near the top edge, clear of the y=10 corridor.
    const mirrored: MapData = {
      version: 1,
      bounds: { width: 100, height: 20 },
      symmetry: 'mirrorX',
      entities: [
        cp('cp0', 10, 10, { owner: 'A' }),
        cp('cp1', 30, 10, { owner: 'A' }),
        cp('cp2', 50, 10, { owner: null }),
        cp('cp3', 70, 10, { owner: 'B' }),
        cp('cp4', 90, 10, { owner: 'B' }),
        spawn('szA', 10, 10, 'A'),
        spawn('szB', 90, 10, 'B'),
        obstacle('o0', 40, 3, 1.5),
        obstacle('o1', 60, 3, 1.5), // mirrorX of o0 across x=50
      ],
    };
    expect(validateMap(mirrored, LINEAR_REQ).ok).toBe(true);

    const skewed: MapData = {
      ...mirrored,
      entities: mirrored.entities.map((e) => (e.id === 'o0' ? obstacle('o0', 40, 5, 1.5) : e)),
    };
    const result = validateMap(skewed, LINEAR_REQ);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('asymmetric');
  });

  it('verifies rot180 symmetry of rectangular footprints', () => {
    // A rot180 pair of rects near the top/bottom edges, clear of the corridor.
    const withRects = goodMap([
      rectObstacle('r0', 40, 3, 3, 1),
      rectObstacle('r1', 60, 17, 3, 1), // rot180 of r0 about (50,10)
    ]);
    expect(validateMap(withRects, LINEAR_REQ).ok).toBe(true);

    // Widen only one of the pair: extents no longer match under the transform.
    const skewed: MapData = {
      ...withRects,
      entities: withRects.entities.map((e) => (e.id === 'r1' ? rectObstacle('r1', 60, 17, 5, 1) : e)),
    };
    const result = validateMap(skewed, LINEAR_REQ);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.code).toBe('asymmetric');
  });
});
