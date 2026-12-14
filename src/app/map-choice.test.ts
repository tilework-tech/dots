import { describe, expect, it } from 'vitest';
import { defaultFogFor, parseSeedInput, RANDOM_MAP_ID, rollSeed, roomSetupText } from './map-choice';

describe('map choice', () => {
  it('rolls short seeds a player can read and type back', () => {
    expect(rollSeed(() => 0)).toBe(1);
    expect(rollSeed(() => 0.999999)).toBe(99999);
    expect(parseSeedInput(' 4821 ')).toBe(4821);
    expect(parseSeedInput('-7')).toBe(-7);
    expect(parseSeedInput('12a')).toBeNull();
    expect(parseSeedInput('')).toBeNull();
    expect(parseSeedInput('99999999999')).toBeNull();
  });

  it('hides the map by default on a random map and shows it on a fixed one', () => {
    expect(defaultFogFor(RANDOM_MAP_ID)).toBe('hidden');
    expect(defaultFogFor('union-station')).toBe('known');
  });

  it('describes a room for both lobby cards', () => {
    expect(roomSetupText({ map: { seed: 4821 } })).toBe('Random map #4821 · Hidden map · 4 villages');
    expect(roomSetupText({ map: { seed: 4821 }, fog: 'known', villages: 8 })).toBe('Random map #4821 · Known map · 8 villages');
    expect(roomSetupText({ villages: 0 })).toBe('Fixed maps · Known map · No villages');
  });
});

describe('the fog a player picks', () => {
  it('is stamped into the match, on a random map or a fixed one', async () => {
    const { proceduralMatchDefinition, soloMatchDefinition } = await import('./setup');
    const random = proceduralMatchDefinition('koth', 4, 'medium', undefined, 'extra', 'known');
    expect(random.ok && random.def.fog).toBe('known');
    const fixed = soloMatchDefinition('koth', 1, 'medium', undefined, undefined, undefined, undefined, 'hidden');
    expect(fixed.ok && fixed.def.fog).toBe('hidden');
    const unset = soloMatchDefinition('koth', 1, 'medium');
    expect(unset.ok && unset.def.fog).toBeUndefined();
  });
});

describe('the setup table before a Hidden-map match', () => {
  it('shows only the blank sheet and the two bases', async () => {
    const { proceduralMap } = await import('../core/procedural/generate');
    const { unscoutedSheet } = await import('./map-choice');
    const map = proceduralMap('koth', 3);
    const sheet = unscoutedSheet(map);
    expect(sheet.presentation?.name).toContain('#3');
    expect(sheet.bounds).toEqual(map.bounds);
    expect(sheet.entities.map((e) => e.kind)).toEqual(['spawnZone', 'spawnZone']);
    expect(sheet.presentation?.scenery).toEqual([]);
  });
});
