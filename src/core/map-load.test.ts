import { describe, expect, it } from 'vitest';

import { cloneMapData, generateMapData, obstaclesOf, parseMapData, regionsOf, unitsOf, validateMap } from './index';
import { footprintBlocksPoint } from './footprint';
import { getMode } from '../modes/registry';
import { mapRequirementsFor } from '../modes/mode';

const SIDES: ['A', 'B'] = ['A', 'B'];

/**
 * The authored-map JSON loader. Behavior is asserted through the loader's `ok`
 * verdict and the resulting map's real `validateMap` verdict — never by inspecting
 * the parsed map's shape. A well-formed authored map loads and validates for its
 * mode; malformed / duplicate-id / unknown-kind input is rejected without throwing.
 */
describe('parseMapData', () => {
  it('rejects malformed JSON without throwing', () => {
    expect(parseMapData('{ not: valid json').ok).toBe(false);
  });

  it('rejects a map whose entities share an id', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [
        { kind: 'spawnZone', id: 'dup', pos: { x: 10, y: 50 }, radius: 5, side: 'A' },
        { kind: 'spawnZone', id: 'dup', pos: { x: 90, y: 50 }, radius: 5, side: 'B' },
      ],
    });
    expect(parseMapData(raw).ok).toBe(false);
  });

  it('rejects a map with an unrecognized entity kind', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [{ kind: 'wormhole', id: 'w1', pos: { x: 10, y: 10 } }],
    });
    expect(parseMapData(raw).ok).toBe(false);
  });

  it('rejects a `unit` entity missing its pos or side', () => {
    const wrap = (entity: object): string =>
      JSON.stringify({ version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities: [entity] });
    expect(parseMapData(wrap({ kind: 'unit', id: 'u1', side: 'A', role: 'civilian' })).ok).toBe(false);
    expect(parseMapData(wrap({ kind: 'unit', id: 'u2', pos: { x: 1, y: 1 }, role: 'civilian' })).ok).toBe(false);
  });

  it('defaults a `unit` entity to a combatant when no role is given', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [{ kind: 'unit', id: 'u1', pos: { x: 5, y: 5 }, side: 'A' }],
    });
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(unitsOf(result.map)[0]!.role).toBe('combatant');
  });

  it('loads a `unit` entity, keeping its role, side, owner and authored path', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [
        {
          kind: 'unit',
          id: 'civ1',
          pos: { x: 50, y: 40 },
          side: 'neutral',
          role: 'civilian',
          owner: 'script',
          path: [{ x: 60, y: 40 }, { x: 70, y: 40 }],
        },
      ],
    });
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const units = unitsOf(result.map);
      expect(units).toHaveLength(1);
      expect(units[0]!.role).toBe('civilian');
      expect(units[0]!.side).toBe('neutral');
      expect(units[0]!.owner).toBe('script');
      expect(units[0]!.pos).toEqual({ x: 50, y: 40 });
      expect(units[0]!.path).toEqual([{ x: 60, y: 40 }, { x: 70, y: 40 }]);
    }
  });

  describe('a unit guard post', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"B",${unit}}]}`;

    it('loads a positive finite radius', () => {
      expect(parseMapData(wrap('"guard":10')).ok).toBe(true);
    });

    it.each([
      ['a zero radius', '"guard":0'],
      ['an infinite radius', '"guard":1e400'],
      ['a string', '"guard":"10"'],
      ['a civilian', '"guard":10,"role":"civilian"'],
      ['a wild animal', '"guard":10,"wild":true'],
      ['a unit with a path', '"guard":10,"path":[{"x":9,"y":9}]'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('guard');
    });
  });

  describe('a unit pace', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"A",${unit}}]}`;

    it('loads a share of the normal pace, up to a rider\'s', () => {
      for (const speed of [0.5, 1, 1.6]) {
        const result = parseMapData(wrap(`"speed":${speed}`));
        expect(result.ok).toBe(true);
        if (result.ok) expect(unitsOf(result.map)[0]!.speed).toBe(speed);
      }
    });

    it.each([
      ['a zero pace', '"speed":0'],
      ['a pace above a rider\'s', '"speed":1.7'],
      ['a negative pace', '"speed":-0.5'],
      ['a string', '"speed":"0.5"'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('speed');
    });
  });

  describe('a region ground', () => {
    const wrap = (extra: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"region","id":"r","shape":"circle","pos":{"x":5,"y":5},"radius":4${extra}}]}`;

    it.each(['cover', 'height', 'slow'])('loads %s ground', (ground) => {
      const result = parseMapData(wrap(`,"ground":"${ground}"`));
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.map.entities[0]).toMatchObject({ kind: 'region', ground });
    });

    it('rejects ground it does not know', () => {
      const result = parseMapData(wrap(',"ground":"lava"'));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('ground');
    });
  });

  describe('a concealed region', () => {
    const wrap = (extra: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"region","id":"r","shape":"circle","pos":{"x":5,"y":5},"radius":4${extra}}]}`;

    it('loads concealing ground', () => {
      const result = parseMapData(wrap(',"concealed":true'));
      expect(result.ok && result.map.entities[0]).toMatchObject({ kind: 'region', concealed: true });
    });

    it('rejects a concealed flag that is not true', () => {
      const result = parseMapData(wrap(',"concealed":"yes"'));
      expect(!result.ok && result.reason).toContain('concealed');
    });
  });

  describe('a unit health', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"A",${unit}}]}`;

    it('loads a positive finite health', () => {
      const result = parseMapData(wrap('"hp":2,"wild":true'));
      expect(result.ok).toBe(true);
      if (result.ok) expect(unitsOf(result.map)[0]!.hp).toBe(2);
    });

    it.each([
      ['a zero health', '"hp":0'],
      ['an infinite health', '"hp":1e400'],
      ['a string', '"hp":"2"'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('hp');
    });
  });

  describe('a unit on watch', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"B",${unit}}]}`;

    it('loads a positive finite reach, on a stander or a patrol', () => {
      for (const unit of ['"watch":14', '"watch":14,"path":[{"x":9,"y":9}]']) {
        const result = parseMapData(wrap(unit));
        expect(result.ok).toBe(true);
        if (result.ok) expect(unitsOf(result.map)[0]!.watch).toBe(14);
      }
    });

    it.each([
      ['a zero reach', '"watch":0'],
      ['an infinite reach', '"watch":1e400'],
      ['a string', '"watch":"14"'],
      ['a civilian', '"watch":14,"role":"civilian"'],
      ['a guard', '"watch":14,"guard":10'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('watch');
    });
  });

  describe('a wounded unit', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"A",${unit}}]}`;

    it('loads a wounded civilian', () => {
      expect(parseMapData(wrap('"role":"civilian","wounded":true')).ok).toBe(true);
    });

    it.each([
      ['a wounded soldier', '"wounded":true'],
      ['a wounded wild animal', '"wild":true,"wounded":true'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('wounded');
    });
  });

  describe('a shielded unit', () => {
    const wrap = (unit: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"unit","id":"u1","pos":{"x":5,"y":5},"side":"A",${unit}}]}`;

    it('loads a civilian shielded by guards round him, through a copy of the map', () => {
      const result = parseMapData(wrap('"role":"civilian","shield":{"radius":5,"guards":2}'));
      expect(result.ok).toBe(true);
      if (result.ok) expect(unitsOf(cloneMapData(result.map))[0]!.shield).toEqual({ radius: 5, guards: 2 });
    });

    it.each([
      ['a shielded soldier', '"role":"combatant","shield":{"radius":5,"guards":2}'],
      ['a zero radius', '"role":"civilian","shield":{"radius":0,"guards":2}'],
      ['no guards', '"role":"civilian","shield":{"radius":5,"guards":0}'],
      ['a fraction of a guard', '"role":"civilian","shield":{"radius":5,"guards":1.5}'],
      ['a bare number', '"role":"civilian","shield":5'],
    ])('rejects %s', (_label, unit) => {
      const result = parseMapData(wrap(unit));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain('shield');
    });
  });

  it('keeps an obstacle authored as switched off, through a copy of the map', () => {
    const raw = `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"obstacle","id":"rubble","pos":{"x":50,"y":50},"radius":4,"inactive":true}]}`;
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(obstaclesOf(cloneMapData(result.map))[0]!.inactive).toBe(true);
  });

  it('judges reachability on the ground as it starts: an obstacle switched off does not block', () => {
    const map = (inactive: boolean) =>
      parseMapData(
        JSON.stringify({
          version: 1,
          bounds: { width: 100, height: 60 },
          symmetry: 'none',
          entities: [
            { kind: 'spawnZone', id: 'spawn-A', pos: { x: 10, y: 30 }, radius: 5, side: 'A' },
            { kind: 'spawnZone', id: 'spawn-B', pos: { x: 90, y: 30 }, radius: 5, side: 'B' },
            { kind: 'region', id: 'span', shape: 'circle', pos: { x: 50, y: 30 }, radius: 3 },
            { kind: 'obstacle', id: 'rubble', pos: { x: 50, y: 30 }, radius: 6, ...(inactive ? { inactive: true } : {}) },
          ],
        }),
      );
    const valid = (inactive: boolean) => {
      const parsed = map(inactive);
      return parsed.ok && validateMap(parsed.map, mapRequirementsFor(getMode('mission'), SIDES)).ok;
    };

    expect(valid(true)).toBe(true);
    expect(valid(false)).toBe(false);
  });

  it('keeps a gate the script opens, through a copy of the map', () => {
    const raw = `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"obstacle","id":"gate","pos":{"x":50,"y":50},"radius":4,"opens":true}]}`;
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(obstaclesOf(cloneMapData(result.map))[0]!.opens).toBe(true);
  });

  it('judges ground behind a gate the script opens as reachable', () => {
    const map = (opens: boolean) =>
      parseMapData(
        JSON.stringify({
          version: 1,
          bounds: { width: 100, height: 60 },
          symmetry: 'none',
          entities: [
            { kind: 'spawnZone', id: 'spawn-A', pos: { x: 10, y: 20 }, radius: 5, side: 'A' },
            { kind: 'spawnZone', id: 'spawn-B', pos: { x: 10, y: 40 }, radius: 5, side: 'B' },
            { kind: 'region', id: 'yard', shape: 'circle', pos: { x: 85, y: 30 }, radius: 3 },
            { kind: 'obstacle', id: 'gate', pos: { x: 70, y: 30 }, footprint: { kind: 'rect', halfWidth: 2, halfHeight: 30, axis: { x: 1, y: 0 } }, ...(opens ? { opens: true } : {}) },
          ],
        }),
      );
    const valid = (opens: boolean) => {
      const parsed = map(opens);
      return parsed.ok && validateMap(parsed.map, mapRequirementsFor(getMode('mission'), SIDES)).ok;
    };

    expect(valid(true)).toBe(true);
    expect(valid(false)).toBe(false);
  });

  describe('a region a side owns, or a vantage', () => {
    const wrap = (fields: string): string =>
      `{"version":1,"bounds":{"width":100,"height":100},"symmetry":"none","entities":[{"kind":"region","id":"r1","shape":"circle","pos":{"x":50,"y":50},"radius":5,${fields}}]}`;

    it('keeps the owner and the vantage, through a copy of the map', () => {
      const result = parseMapData(wrap('"owner":"A","vantage":80'));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const [region] = regionsOf(cloneMapData(result.map));
      expect(region!.owner).toBe('A');
      expect(region!.vantage).toBe(80);
    });

    it('loads a vantage over the whole map', () => {
      const result = parseMapData(wrap('"vantage":"map"'));
      expect(result.ok).toBe(true);
      if (result.ok) expect(regionsOf(result.map)[0]!.vantage).toBe('map');
    });

    it.each([
      ['a zero vantage', '"vantage":0', 'vantage'],
      ['an infinite vantage', '"vantage":1e400', 'vantage'],
      ['a vantage named otherwise', '"vantage":"all"', 'vantage'],
      ['an owner that is not a side id', '"owner":3', 'owner'],
    ])('rejects %s', (_label, fields, word) => {
      const result = parseMapData(wrap(fields));
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain(word);
    });
  });

  it('rejects well-formed JSON that is structurally not a map (missing bounds)', () => {
    const raw = JSON.stringify({ version: 1, symmetry: 'none', entities: [] });
    expect(parseMapData(raw).ok).toBe(false);
  });

  it('rejects a known-kind entity that is missing a required field', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      // A payload with its path present but no `progressTicks` — a per-kind field guard.
      entities: [{ kind: 'payload', id: 'cart', path: [{ x: 10, y: 50 }, { x: 90, y: 50 }], side: 'A' }],
    });
    expect(parseMapData(raw).ok).toBe(false);
  });

  it('round-trips a generated map through JSON so it still loads and validates', () => {
    const map = generateMapData({ seed: 5, layout: 'linear' });
    const result = parseMapData(JSON.stringify(map));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        validateMap(result.map, mapRequirementsFor(getMode('linear-cp'), SIDES, true)),
      ).toEqual({ ok: true });
    }
  });

  it('hydrates an obstacle authored with a rectangular footprint, preserving its orientation', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [
        {
          kind: 'obstacle',
          id: 'wagon',
          pos: { x: 50, y: 50 },
          footprint: { kind: 'rect', halfWidth: 12, halfHeight: 2, axis: { x: 1, y: 0 } },
        },
      ],
    });
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const [obs] = obstaclesOf(result.map);
      // The long (x) axis blocks 10 units out; the short (y) axis is clear there.
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 60, 50, 0)).toBe(true);
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 50, 60, 0)).toBe(false);
    }
  });

  it('hydrates an obstacle authored with a circle footprint', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [
        { kind: 'obstacle', id: 'rock', pos: { x: 50, y: 50 }, footprint: { kind: 'circle', radius: 8 } },
      ],
    });
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const [obs] = obstaclesOf(result.map);
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 57, 50, 0)).toBe(true); // within radius 8
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 59, 50, 0)).toBe(false); // beyond it
    }
  });

  it('still hydrates a legacy radius-only obstacle as a circle', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      entities: [{ kind: 'obstacle', id: 'rock', pos: { x: 50, y: 50 }, radius: 8 }],
    });
    const result = parseMapData(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      const [obs] = obstaclesOf(result.map);
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 57, 50, 0)).toBe(true);
      expect(footprintBlocksPoint(obs!.footprint, obs!.pos, 59, 50, 0)).toBe(false);
    }
  });

  it('rejects an obstacle with a malformed footprint without throwing', () => {
    const raw = JSON.stringify({
      version: 1,
      bounds: { width: 100, height: 100 },
      symmetry: 'none',
      // A rect footprint missing its extents.
      entities: [{ kind: 'obstacle', id: 'bad', pos: { x: 50, y: 50 }, footprint: { kind: 'rect' } }],
    });
    expect(parseMapData(raw).ok).toBe(false);
  });
});

it('rejects malformed presentation instead of admitting invalid rail geometry', () => {
  for (const scenery of [[{ kind: 'rail', points: [{ x: 0, y: 0 }] }],
    [{ kind: 'floor', pos: { x: 0, y: 0 }, width: -2, height: 3 }],
    [{ kind: 'label', pos: { x: 0, y: 0 }, text: 123 }]]) {
    expect(parseMapData(JSON.stringify({ version: 1, bounds: { width: 100, height: 100 },
      symmetry: 'none', entities: [], presentation: { id: 'test', name: 'Test', description: '', scenery } })))
      .toMatchObject({ ok: false, reason: 'invalid map presentation' });
  }
});

const TRAIN = { kind: 'train', points: [{ x: 0, y: 50 }, { x: 100, y: 50 }], timerId: 'line', firstSeconds: 2, everySeconds: 24, count: 3, travelSeconds: 12 };
const withScenery = (scenery: unknown[]) => JSON.stringify({ version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities: [],
  presentation: { id: 'test', name: 'Test', description: '', scenery } });

it('loads a road along its course', () => {
  const road = { kind: 'road', points: [{ x: 0, y: 50 }, { x: 40, y: 60 }, { x: 100, y: 50 }], width: 6 };
  const result = parseMapData(withScenery([road]));

  expect(result.ok && result.map.presentation?.scenery).toEqual([road]);
});

it.each([
  ['a single point', { kind: 'road', points: [{ x: 0, y: 50 }], width: 6 }],
  ['no width', { kind: 'road', points: [{ x: 0, y: 50 }, { x: 9, y: 50 }] }],
  ['a zero width', { kind: 'road', points: [{ x: 0, y: 50 }, { x: 9, y: 50 }], width: 0 }],
  ['a point that is not a point', { kind: 'road', points: [{ x: 0, y: 50 }, { x: 'far', y: 50 }], width: 6 }],
])('rejects a road with %s', (_, road) => {
  expect(parseMapData(withScenery([road])).ok).toBe(false);
});

it('loads a train timetable along its track', () => {
  const result = parseMapData(withScenery([TRAIN]));

  expect(result.ok && result.map.presentation?.scenery).toEqual([TRAIN]);
});

it('loads a train timetable that stands at the end of its track', () => {
  const result = parseMapData(withScenery([{ ...TRAIN, dwellSeconds: 8 }]));

  expect(result.ok && result.map.presentation?.scenery).toEqual([{ ...TRAIN, dwellSeconds: 8 }]);
});

it('loads a boat timetable, which sails its course rather than running rails', () => {
  const boat = { ...TRAIN, vehicle: 'boat', dwellSeconds: 8 };
  const result = parseMapData(withScenery([boat]));

  expect(result.ok && result.map.presentation?.scenery).toEqual([boat]);
  expect(parseMapData(withScenery([{ ...TRAIN, vehicle: 'zeppelin' }]))).toMatchObject({ ok: false, reason: 'invalid map presentation' });
});

it('loads a region marked for the player to see, and rejects a mark that is not a yes or no', () => {
  const region = { kind: 'region', id: 'landing', shape: 'circle', pos: { x: 50, y: 50 }, radius: 10, marked: true };
  const map = (r: unknown) => JSON.stringify({ version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities: [r] });

  const result = parseMapData(map(region));
  expect(result.ok && result.map.entities[0]).toEqual(region);
  expect(parseMapData(map({ ...region, marked: 'yes' })).ok).toBe(false);
});

it('rejects a train that has no track to run, no timer, or no sensible timetable', () => {
  for (const bad of [{ points: [{ x: 0, y: 0 }] }, { timerId: '' }, { everySeconds: 0 }, { travelSeconds: -1 }, { count: 0 }, { count: 1.5 }, { firstSeconds: -2 }, { dwellSeconds: -1 }]) {
    expect(parseMapData(withScenery([{ ...TRAIN, ...bad }]))).toMatchObject({ ok: false, reason: 'invalid map presentation' });
  }
});

it('rejects bridge scenery with invalid orientation or closed-span metadata', () => {
  for (const metadata of [{ angle: 'north' }, { angle: null }, { closedBy: 12 }, { closedBy: '' }]) {
    expect(parseMapData(JSON.stringify({ version: 1, bounds: { width: 100, height: 100 }, symmetry: 'none', entities: [],
      presentation: { id: 'bad', name: 'Bad', description: '', scenery: [
        { kind: 'bridge', pos: { x: 50, y: 50 }, width: 20, height: 8, ...metadata },
      ] } }))).toMatchObject({ ok: false, reason: 'invalid map presentation' });
  }
});
