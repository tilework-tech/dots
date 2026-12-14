import { expect, it } from 'vitest';
import { generate5cp } from './generate';
import { cloneMapData, obstaclesOf } from './map';
import { parseMapData } from './map-load';
import { Simulation } from './simulation';

it('preserves obstacle artwork through generated maps, saved JSON, cloning and simulation', () => {
  const generated = generate5cp({ theme: 'harbor', seed: 42 });
  expect(generated.ok).toBe(true);
  if (!generated.ok) return;
  const original = obstaclesOf(generated.map);
  expect(original.every((o) => typeof o.appearance === 'string')).toBe(true);
  const loaded = parseMapData(JSON.stringify(generated.map));
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) return;
  const copied = cloneMapData(loaded.map);
  const sim = new Simulation({ obstacles: obstaclesOf(copied) });
  // JSON canonically serializes -0 as 0; compare the persisted geometry.
  expect(JSON.stringify(sim.obstacles.map((o) => [o.appearance, o.footprint])))
    .toBe(JSON.stringify(original.map((o) => [o.appearance, o.footprint])));
});
