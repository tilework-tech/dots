import { describe, expect, it } from 'vitest';
import { capturePointsOf, spawnZonesOf } from '../core/map';
import { measureDensity } from '../core/procedural/density';
import { proceduralMap } from '../core/procedural/generate';
import { applyMoveOrder } from '../input/order';
import { SOLO_MODES } from '../menu/menu';
import { parseSetupPreferences, serializeSetupPreferences } from '../menu/preferences';
import { parseRoomSetup } from '../net/lobby';
import { MapNavigation } from '../render/navigation';
import { createMatchSimulation } from './match';
import { roomSetupText } from './map-choice';
import { proceduralMatchDefinition } from './setup';

describe('random map sizes', () => {
  it('keeps old seeds unchanged and ignores unsupported room sizes', () => {
    expect(proceduralMap('koth', 42, 'normal')).toEqual(proceduralMap('koth', 42));
    expect(parseRoomSetup({map: {seed: 17, size: 'giant'}})).toEqual({map: {seed: 17}});
    expect(roomSetupText(parseRoomSetup({map: {seed: 17, size: 'huge'}}))).toContain('Huge');
    expect(parseSetupPreferences(serializeSetupPreferences({ ...parseSetupPreferences(null), mapSize: 'large' })).mapSize).toBe('large');
    expect(parseSetupPreferences('{"mapSize":"giant"}').mapSize).toBe('normal');
  });

  it.each(SOLO_MODES)('builds playable %s maps with room for eight villages', (mode) => {
    for (const size of ['large', 'huge'] as const) {
      const result = proceduralMatchDefinition(mode, 17, 'medium', undefined, 'extra', 'hidden', 8, size);
      if (!result.ok) throw new Error(result.reason);
      const { map, tuning } = result.def;
      const { width, height } = map!.bounds;
      expect(width * height).toBeCloseTo(320 * 200 * (size === 'large' ? 2 : 4));
      expect(width / height).toBeCloseTo(1.6);
      expect(tuning.villages?.sites).toHaveLength(8);
      expect(spawnZonesOf(map!)[1]!.pos.x).toBeGreaterThan(width * 0.75);
      for (const [w, h] of [[915,412], [780,360], [412,915], [1440,900]] as const) {
        const cam = new MapNavigation(map!.bounds).camera({width: w, height: h});
        expect(width * cam.scale).toBeGreaterThanOrEqual(w - 1e-8);
        expect(height * cam.scale).toBeGreaterThanOrEqual(h - 1e-8);
      }
    }
  });

  it('keeps dense, gated approaches to the hill and the opening march near its normal duration', () => {
    const result = proceduralMatchDefinition('koth', 42, 'hard', undefined, 'extra', 'known', 0, 'huge');
    if (!result.ok) throw new Error(result.reason);
    const map = result.def.map!;
    const hill = capturePointsOf(map)[0]!;
    expect(hill.pos).toEqual({ x: 320, y: 200 });
    const density = measureDensity(map);
    expect(density.terrain).toBeGreaterThan(0.2);
    expect(density.minChokes).toBeGreaterThanOrEqual(2);
    expect(density.minRoutes).toBeGreaterThanOrEqual(2);
    const { sim } = createMatchSimulation(JSON.parse(JSON.stringify(result.def)));
    expect(sim.villages).toHaveLength(0);
    applyMoveOrder(sim.dots, {owner: 'A', selection: {kind: 'all'}, path: [hill.pos]}, sim.navGrid);
    const arrived = () => sim.dots.some(d => d.side === 'A' && Math.hypot(d.pos.x - hill.pos.x, d.pos.y - hill.pos.y) < hill.radius);
    for (let i = 0; i < 60 * 25 && !arrived(); i++) sim.step(1 / 60);
    expect(arrived()).toBe(true);
  });
});
