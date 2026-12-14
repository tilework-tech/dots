import { describe, expect, it } from 'vitest';

import { createCapturePoint, createFlag, createPayload, validateMap } from '../core/index';
import type { Entity, MapData } from '../core/index';
import { getMode } from './registry';
import { mapRequirementsFor } from './mode';

/**
 * Behavior tests for wiring a mode's declared requirements into the map validator.
 * A mode says which entity kinds a map must provide; the validator rejects a map
 * that omits them. Tests assert the validator's observable verdict, not shapes.
 */

const SPAWN_A: Entity = { kind: 'spawnZone', id: 'sz-A', pos: { x: 10, y: 50 }, radius: 5, side: 'A' };
const SPAWN_B: Entity = { kind: 'spawnZone', id: 'sz-B', pos: { x: 90, y: 50 }, radius: 5, side: 'B' };

function mapWith(entities: Entity[]): MapData {
  return { version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities };
}

describe('mode requirements ↔ map validator', () => {
  it('accepts a map that provides the mode’s required entity kinds and covers every side', () => {
    const req = mapRequirementsFor(getMode('koth'), ['A', 'B']);
    const map = mapWith([
      createCapturePoint({ id: 'hill', pos: { x: 50, y: 50 }, radius: 10 }),
      SPAWN_A,
      SPAWN_B,
    ]);

    expect(validateMap(map, req)).toEqual({ ok: true });
  });

  it('rejects a map missing the mode’s required capture point', () => {
    const req = mapRequirementsFor(getMode('koth'), ['A', 'B']);
    const map = mapWith([SPAWN_A, SPAWN_B]); // no capture point

    const result = validateMap(map, req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('missingEntityKind');
  });

  it('accepts an escort map that provides the required payload and covers every side', () => {
    const req = mapRequirementsFor(getMode('escort'), ['A', 'B']);
    const map = mapWith([
      createPayload({ id: 'cart', path: [{ x: 10, y: 50 }, { x: 90, y: 50 }], progressTicks: 100, side: 'A' }),
      SPAWN_A,
      SPAWN_B,
    ]);

    expect(validateMap(map, req)).toEqual({ ok: true });
  });

  it('rejects an escort map missing the required payload', () => {
    const req = mapRequirementsFor(getMode('escort'), ['A', 'B']);
    const map = mapWith([SPAWN_A, SPAWN_B]); // no payload

    const result = validateMap(map, req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('missingEntityKind');
  });

  it('accepts a ctf map that provides the required flag and region and covers every side', () => {
    const req = mapRequirementsFor(getMode('ctf'), ['A', 'B']);
    const base: Entity = { kind: 'region', id: 'base-A', shape: 'circle', pos: { x: 20, y: 50 }, radius: 5 };
    const map = mapWith([
      createFlag({ id: 'flag-A', home: { x: 80, y: 50 }, side: 'A', goalRegionId: 'base-A' }),
      base,
      SPAWN_A,
      SPAWN_B,
    ]);

    expect(validateMap(map, req)).toEqual({ ok: true });
  });

  it('rejects a ctf map missing the required flag', () => {
    const req = mapRequirementsFor(getMode('ctf'), ['A', 'B']);
    const base: Entity = { kind: 'region', id: 'base-A', shape: 'circle', pos: { x: 20, y: 50 }, radius: 5 };
    const map = mapWith([base, SPAWN_A, SPAWN_B]); // no flag

    const result = validateMap(map, req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('missingEntityKind');
  });

  it('rejects a ctf map missing the required region', () => {
    const req = mapRequirementsFor(getMode('ctf'), ['A', 'B']);
    const map = mapWith([
      createFlag({ id: 'flag-A', home: { x: 80, y: 50 }, side: 'A', goalRegionId: 'base-A' }),
      SPAWN_A,
      SPAWN_B,
    ]); // no region

    const result = validateMap(map, req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('missingEntityKind');
  });
});
