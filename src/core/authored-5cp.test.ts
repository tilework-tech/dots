import { describe, expect, it } from 'vitest';
import { authoredFiveCp, listFiveCpMaps } from './authored-5cp';
import { capturePointsOf, cloneMapData, obstaclesOf, spawnZonesOf } from './map';
import { parseMapData } from './map-load';
import { validateMap } from './validate';
import { footprintBlocksPoint } from './footprint';
import { buildMatchDefinition } from '../app/setup';
import { createMatchSimulation } from '../app/match';

const entries = listFiveCpMaps();
describe('authored 5CP rotation', () => {
  it.each(entries)('$name has symmetric, traversable objectives and clear spawn formations', ({ id }) => {
    const map = authoredFiveCp(0, id)!;
    expect(validateMap(map, { requiredEntityKinds: ['capturePoint'], sides: ['A','B'],
      requireSymmetry: true, dotRadius: 3, cellSize: 1 })).toEqual({ ok: true });
    const result = buildMatchDefinition({ modeId: 'linear-cp', mapId: id, seed: 93,
      layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { sim } = createMatchSimulation(result.def);
    for (const dot of sim.dots) {
      expect(obstaclesOf(map).some(o => footprintBlocksPoint(o.footprint,o.pos,dot.pos.x,dot.pos.y,1))).toBe(false);
    }
    for (const p of [...capturePointsOf(map), ...spawnZonesOf(map)]) {
      expect(obstaclesOf(map).some(o => footprintBlocksPoint(o.footprint,o.pos,p.pos.x,p.pos.y,p.radius))).toBe(false);
    }
    // Reserve both rear/flank muster pockets at every possible trailing point.
    // This catches rooms that pass objective reachability but trap later reinforcements.
    for (const p of capturePointsOf(map)) {
      for (const side of [-1, 1]) {
        const pocket = { x: p.pos.x - side * 18.3, y: p.pos.y + side * 18.3 };
        expect(obstaclesOf(map).filter(o => footprintBlocksPoint(o.footprint,o.pos,pocket.x,pocket.y,5.7)).map(o => o.id)).toEqual([]);
      }
    }
    expect(sim.scenery).toEqual(map.presentation!.scenery);
    for (let tick = 0; tick < 120; tick++) sim.step(1/60);
    expect(sim.dots.every(d => Number.isFinite(d.pos.x) && Number.isFinite(d.pos.y))).toBe(true);
  });

  it.each(entries)('$name keeps presentation in serialized definitions without sharing mutable state', ({ id }) => {
    const map = authoredFiveCp(0,id)!;
    const loaded = parseMapData(JSON.stringify(map));
    expect(loaded).toEqual({ ok: true, map });
    const copy = cloneMapData(map);
    copy.presentation!.scenery.length = 0;
    copy.entities.length = 0;
    expect(authoredFiveCp(999,id)).toEqual(map);
    expect(map.presentation!.scenery.length).toBeGreaterThan(0);
  });

  it('uses explicit maps and names ahead of legacy theme/seed controls', () => {
    const base = { modeId: 'linear-cp', seed: 0, layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' as const };
    const result = buildMatchDefinition({ ...base, seed: 200, mapId: entries[0]!.id, theme: 'harbor', maxAttempts: 0 });
    expect(result.ok && result.def.map).toEqual(authoredFiveCp(0,entries[0]!.id));
    const explicit = authoredFiveCp(0,entries[2]!.id)!;
    const custom = buildMatchDefinition({ ...base, map: explicit, theme: 'freight-yard' });
    expect(custom.ok && custom.def.map).toEqual(explicit);
    expect(buildMatchDefinition({ ...base, mapId: 'missing' })).toMatchObject({ ok: false });
  });
});
