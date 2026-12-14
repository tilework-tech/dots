import { describe, expect, it } from 'vitest';
import { createCapturePoint } from '../core/capture';
import { createDot } from '../core/dot';
import type { Region } from '../core/entities';
import { CONCEAL_REVEAL, FogField } from './fog';

const WORLD = { width: 200, height: 100 };
/** Explicit dials so the geometry under test is exact, not the shipped defaults. */
const OPTS = { world: WORLD, visionRadius: 20, cellSize: 4, edgeSoftness: 8 } as const;

describe('FogField', () => {
  it('shows the whole map\u2019s ground from the first frame but no enemy before any is in sight', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    const enemy = createDot({ id: 1, side: 'B', pos: { x: 100, y: 50 } });
    const own = createDot({ id: 2, side: 'A', pos: { x: 100, y: 50 } });

    // Nothing in sight yet: the ground is known everywhere, but no enemy is drawn.
    expect(fog.shouldRender(enemy)).toBe(false);
    for (const corner of [{ x: 1, y: 1 }, { x: 199, y: 1 }, { x: 1, y: 99 }, { x: 199, y: 99 }, { x: 100, y: 50 }]) {
      expect(fog.stateAtPoint(corner)).toBe('seen');
    }
    // Your own dots are always visible to you, even before any vision is computed.
    expect(fog.shouldRender(own)).toBe(true);
  });

  it('draws no dot, of either side, until it has crossed the edge onto the field', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 195, y: 50 } })]);

    expect(fog.shouldRender(createDot({ id: 2, side: 'A', pos: { x: 203, y: 50 } }))).toBe(false);
    expect(fog.shouldRender(createDot({ id: 3, side: 'B', pos: { x: 201, y: 50 } }))).toBe(false);
    expect(fog.shouldRender(createDot({ id: 4, side: 'A', pos: { x: -1, y: 50 } }))).toBe(false);
    expect(fog.shouldRender(createDot({ id: 5, side: 'B', pos: { x: 199, y: 50 } }))).toBe(true);
    expect(fog.shouldRender(createDot({ id: 6, side: 'A', pos: { x: 100, y: 100 } }))).toBe(true);
  });

  it('shows the ground far from any friendly unit but still hides enemies out of sight', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 50 } })]);
    const enemy = createDot({ id: 2, side: 'B', pos: { x: 180, y: 50 } });

    expect(fog.stateAtPoint({ x: 180, y: 50 })).toBe('seen');
    expect(fog.stateAtPoint({ x: 20, y: 50 })).toBe('clear');
    expect(fog.shouldRender(enemy)).toBe(false);
  });

  it('shows wild animals out of sight', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 50 } })]);
    const deer = createDot({ id: 2, side: 'wild', role: 'civilian', wild: true, pos: { x: 180, y: 50 } });
    expect(fog.shouldRender(deer)).toBe(true);
  });

  it('reveals a circle around a friendly unit and hides enemies beyond it', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    const scout = createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } });
    fog.update([scout]);

    const near = createDot({ id: 2, side: 'B', pos: { x: 110, y: 50 } }); // 10 < 20
    const far = createDot({ id: 3, side: 'B', pos: { x: 160, y: 50 } }); // 60 > 20

    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('clear');
    expect(fog.shouldRender(near)).toBe(true);
    expect(fog.shouldRender(far)).toBe(false);
  });

  it('veils ground the scout has left and hides live enemies there', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 30, y: 50 } })]);
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 170, y: 50 } })]);

    // Where the scout was is out of sight again.
    expect(fog.stateAtPoint({ x: 30, y: 50 })).toBe('seen');
    // Where the scout is now is currently seen.
    expect(fog.stateAtPoint({ x: 170, y: 50 })).toBe('clear');
    // An enemy sitting there is not drawn — you have no eyes on it.
    const ghost = createDot({ id: 2, side: 'B', pos: { x: 30, y: 50 } });
    expect(fog.shouldRender(ghost)).toBe(false);
  });

  it('reveals the union of several friendly units’ vision', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([
      createDot({ id: 1, side: 'A', pos: { x: 30, y: 50 } }),
      createDot({ id: 2, side: 'A', pos: { x: 170, y: 50 } }),
    ]);

    // An enemy near either friendly is seen; the gap between them is not.
    expect(fog.shouldRender(createDot({ id: 3, side: 'B', pos: { x: 35, y: 50 } }))).toBe(true);
    expect(fog.shouldRender(createDot({ id: 4, side: 'B', pos: { x: 165, y: 50 } }))).toBe(true);
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');
  });

  it('grants vision around a capture point the local team owns', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    const mine = createCapturePoint({ pos: { x: 100, y: 50 }, radius: 10, owner: 'A' });
    // No friendly dots at all — the owned point is the only vision source.
    fog.update([], [mine]);

    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('clear');
    expect(fog.shouldRender(createDot({ id: 1, side: 'B', pos: { x: 100, y: 50 } }))).toBe(true);
  });

  it('does not grant vision around a capture point the local team does not own', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    const enemyPoint = createCapturePoint({ pos: { x: 100, y: 50 }, radius: 10, owner: 'B' });
    const neutralPoint = createCapturePoint({ pos: { x: 40, y: 50 }, radius: 10, owner: null });
    fog.update([], [enemyPoint, neutralPoint]);

    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');
    expect(fog.stateAtPoint({ x: 40, y: 50 })).toBe('seen');
  });

  it('always shows your own units, even out of any other unit’s sight', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 30, y: 50 } })]);

    // A second friendly far outside the first’s vision is still your own — always shown.
    const lone = createDot({ id: 2, side: 'A', pos: { x: 170, y: 50 } });
    expect(fog.stateAtPoint({ x: 170, y: 50 })).toBe('seen');
    expect(fog.shouldRender(lone)).toBe(true);
  });

  it('keys vision off the local team, so team B sees and team A hides', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'B' });
    const scout = createDot({ id: 1, side: 'B', pos: { x: 100, y: 50 } });
    fog.update([scout]);

    expect(fog.shouldRender(scout)).toBe(true);
    expect(fog.shouldRender(createDot({ id: 2, side: 'A', pos: { x: 105, y: 50 } }))).toBe(true);
    expect(fog.shouldRender(createDot({ id: 3, side: 'A', pos: { x: 160, y: 50 } }))).toBe(false);
  });
});

describe('FogField — owned ground and vantages', () => {
  const yard: Region = { kind: 'region', id: 'yard', shape: 'rect', pos: { x: 160, y: 50 }, width: 40, height: 20, owner: 'A' };
  const hill: Region = { kind: 'region', id: 'hill', shape: 'circle', pos: { x: 20, y: 20 }, radius: 5, vantage: 60 };
  const tower: Region = { kind: 'region', id: 'tower', shape: 'circle', pos: { x: 20, y: 20 }, radius: 5, vantage: 'map' };

  it('shows ground the local team owns with no unit near it, and its enemies there', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([], [], [yard]);

    expect(fog.stateAtPoint({ x: 142, y: 42 })).toBe('clear');
    expect(fog.stateAtPoint({ x: 178, y: 58 })).toBe('clear');
    expect(fog.shouldRender(createDot({ id: 1, side: 'B', pos: { x: 175, y: 45 } }))).toBe(true);
    // Vision ends at its edge: ground well beyond it stays veiled.
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');
    expect(fog.stateAtPoint({ x: 160, y: 85 })).toBe('seen');
  });

  it('shows a round piece of owned ground to its rim, and no further', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([], [], [{ kind: 'region', id: 'green', shape: 'circle', pos: { x: 50, y: 50 }, radius: 15, owner: 'A' }]);

    expect(fog.stateAtPoint({ x: 50, y: 37 })).toBe('clear');
    expect(fog.stateAtPoint({ x: 61, y: 61 })).toBe('clear');
    expect(fog.stateAtPoint({ x: 50, y: 80 })).toBe('seen');
  });

  it('does not show owned ground while it is a marker held back from the player, and shows it once it is marked', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([], [], [{ ...yard, marked: false }]);
    expect(fog.stateAtPoint({ x: 160, y: 50 })).toBe('seen');

    fog.update([], [], [{ ...yard, marked: true }]);
    expect(fog.stateAtPoint({ x: 160, y: 50 })).toBe('clear');
  });

  it('does not show ground another side owns', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'B' });
    fog.update([], [], [yard]);
    expect(fog.stateAtPoint({ x: 160, y: 50 })).toBe('seen');
  });

  it('sees no further from an empty vantage than from anywhere else', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 50 } })], [], [hill]);

    expect(fog.stateAtPoint({ x: 70, y: 20 })).toBe('seen');
    expect(fog.activeVantages.has('hill')).toBe(false);
  });

  it('sees out to the vantage\u2019s reach while a friendly unit stands on it', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 22, y: 21 } })], [], [hill]);

    expect(fog.activeVantages.has('hill')).toBe(true);
    expect(fog.stateAtPoint({ x: 65, y: 20 })).toBe('clear');
    expect(fog.shouldRender(createDot({ id: 2, side: 'B', pos: { x: 60, y: 40 } }))).toBe(true);
    expect(fog.stateAtPoint({ x: 100, y: 20 })).toBe('seen');
  });

  it('sees the whole map from a whole-map vantage, and loses that sight once the unit steps off', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 20 } })], [], [tower]);

    for (const corner of [{ x: 1, y: 1 }, { x: 199, y: 1 }, { x: 1, y: 99 }, { x: 199, y: 99 }]) {
      expect(fog.stateAtPoint(corner)).toBe('clear');
    }
    expect(fog.shouldRender(createDot({ id: 2, side: 'B', pos: { x: 195, y: 95 } }))).toBe(true);

    fog.update([createDot({ id: 1, side: 'A', pos: { x: 60, y: 60 } })], [], [tower]);
    expect(fog.activeVantages.has('tower')).toBe(false);
    expect(fog.stateAtPoint({ x: 199, y: 1 })).toBe('seen');
    expect(fog.shouldRender(createDot({ id: 2, side: 'B', pos: { x: 195, y: 95 } }))).toBe(false);
  });

  it('is not lit for the local team by an enemy standing on it', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    fog.update([createDot({ id: 1, side: 'B', pos: { x: 20, y: 20 } })], [], [tower]);

    expect(fog.activeVantages.has('tower')).toBe(false);
    expect(fog.stateAtPoint({ x: 199, y: 99 })).toBe('seen');
  });
});

describe('FogField — concealed ground', () => {
  const wood: Region = { kind: 'region', shape: 'circle', id: 'culvert', pos: { x: 50, y: 50 }, radius: 6, concealed: true };
  const see = (scoutAt: { x: number; y: number }, regions: Region[] = [wood]) => {
    const fog = new FogField({ world: { width: 100, height: 100 }, localTeam: 'A' });
    const scout = createDot({ id: 1, side: 'A', pos: scoutAt });
    const lurker = createDot({ id: 2, side: 'B', pos: { x: 52, y: 50 } });
    fog.update([scout, lurker], [], regions);
    return fog.shouldRender(lurker);
  };

  it('hides an enemy in concealed ground from a soldier in plain sight of it', () => {
    expect(see({ x: 70, y: 50 }, [])).toBe(true);
    expect(see({ x: 70, y: 50 })).toBe(false);
  });

  it('shows an enemy in concealed ground to a soldier close enough to find it', () => {
    expect(see({ x: 52 + CONCEAL_REVEAL - 0.5, y: 50 })).toBe(true);
  });

  it('under dark fog hides ground never seen and remembers ground once scouted', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A', dark: true });
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('hidden');
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 100, y: 50 } })]);
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('clear');
    expect(fog.stateAtPoint({ x: 180, y: 50 })).toBe('hidden');
    fog.update([createDot({ id: 1, side: 'A', pos: { x: 20, y: 50 } })]);
    expect(fog.stateAtPoint({ x: 100, y: 50 })).toBe('seen');
    expect(fog.isDiscovered({ x: 100, y: 50 })).toBe(true);
    expect(fog.isDiscovered({ x: 180, y: 50 })).toBe(false);
  });

  it('knows all ground from the start when the fog is soft', () => {
    const fog = new FogField({ ...OPTS, localTeam: 'A' });
    expect(fog.dark).toBe(false);
    expect(fog.isDiscovered({ x: 180, y: 50 })).toBe(true);
  });
});
