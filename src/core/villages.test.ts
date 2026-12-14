import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { proceduralMap } from './procedural/generate';
import { Simulation } from './simulation';
import { AUTHORED_MODES, authoredMap, listAuthoredMaps } from './authored-maps';
import { capturePointsOf, flagsOf, payloadsOf, spawnZonesOf } from './map';
import type { MapData } from './map';
import { companySize, placeVillages, VILLAGE_COUNTS, VILLAGE_DEFAULTS } from './villages';
import type { VillageSite } from './villages';
import type { VillageRules } from './villages';

const DT = 1 / 60;

function rules(over: Partial<VillageRules> = {}): VillageRules {
  return {
    sites: [{ id: 'v', name: 'Ashby', pos: { x: 100, y: 50 }, radius: 11, company: { A: 2, B: 6 } }],
    ...VILLAGE_DEFAULTS,
    ...over,
  };
}

function sim(pool = 10, over: Partial<VillageRules> = {}): Simulation {
  return new Simulation({
    sides: ['A', 'B'],
    world: { width: 200, height: 100 },
    spawnA: { x: 10, y: 50 },
    spawnB: { x: 190, y: 50 },
    reinforcementPool: pool,
    villages: rules(over),
  });
}

function put(s: Simulation, side: string, n: number, at: { x: number; y: number }): void {
  for (let i = 0; i < n; i++) s.addDot(createDot({ id: 1000 + s.dots.length, side, pos: { x: at.x + (i % 3) * 2 - 2, y: at.y + Math.floor(i / 3) * 2 - 1 } }));
}

function run(s: Simulation, seconds: number): void {
  for (let t = 0; t < Math.round(seconds / DT); t++) s.step(DT);
}

describe('villages', () => {
  it.each([[6, 4], [9, 4], [2, 12]])('take %i troops about %i seconds to capture', (count, seconds) => {
    const s = sim();
    put(s, 'A', count, { x: 100, y: 50 });
    run(s, seconds - 0.1);
    expect(s.villages[0]!.owner).toBeNull();
    run(s, 0.2);
    expect(s.villages[0]!.owner).toBe('A');
  });

  it('freeze while both sides stand in them', () => {
    const s = sim();
    put(s, 'A', 6, { x: 96, y: 50 });
    put(s, 'B', 1, { x: 106, y: 58 });
    run(s, 0.5);
    const progress = s.villages[0]!.progress;
    run(s, 0.5);
    expect(s.villages[0]!.contested).toBe(true);
    expect(s.villages[0]!.progress).toBe(progress);
  });

  it('raise a company of the holder\'s size each period, filing out of the village toward the holder', () => {
    const s = sim();
    put(s, 'B', 6, { x: 100, y: 50 });
    run(s, VILLAGE_DEFAULTS.captureSeconds + 0.5);
    expect(s.villages[0]!.owner).toBe('B');
    const before = s.dots.length;
    run(s, VILLAGE_DEFAULTS.periodSeconds - 1);
    expect(s.dots.length).toBe(before);
    while (s.dots.length === before) run(s, DT);
    for (const d of s.dots.slice(before)) expect(Math.hypot(d.pos.x - 100, d.pos.y - 50)).toBeLessThan(3);
    run(s, 3);
    const raised = s.dots.slice(before);
    expect(raised).toHaveLength(6);
    for (const d of raised) {
      expect(d.side).toBe('B');
      expect(s.isVillager(d.id)).toBe(true);
      expect(d.target).not.toBeNull();
      expect(d.target!.x).toBeGreaterThan(100);
    }
  });

  it('send no company while the village is contested', () => {
    const s = sim();
    put(s, 'A', 6, { x: 100, y: 50 });
    run(s, VILLAGE_DEFAULTS.captureSeconds + 0.5);
    put(s, 'B', 1, { x: 108, y: 54 });
    const before = s.dots.length;
    // B's lone man and A's crowd do not touch here, so the village stays contested for the period.
    s.dots.forEach((d) => { d.hp = 1e9; d.maxHp = 1e9; });
    run(s, VILLAGE_DEFAULTS.periodSeconds + 3);
    expect(s.dots.length).toBe(before);
  });

  it('do not draw on the reinforcement pool when their men die', () => {
    const s = sim(5);
    put(s, 'A', 6, { x: 100, y: 50 });
    run(s, VILLAGE_DEFAULTS.captureSeconds + 0.5 + VILLAGE_DEFAULTS.periodSeconds + 2);
    const villager = s.dots.find((d) => s.isVillager(d.id))!;
    const regular = s.dots.find((d) => !s.isVillager(d.id))!;
    villager.hp = -1;
    run(s, DT);
    expect(s.getPool('A')).toBe(5);
    regular.hp = -1;
    run(s, DT);
    expect(s.getPool('A')).toBe(4);
  });

  it('are worth more nearer the enemy', () => {
    const own = { x: 20, y: 100 };
    const enemy = { x: 300, y: 100 };
    expect(companySize({ x: 80, y: 100 }, own, enemy)).toBe(2);
    expect(companySize({ x: 240, y: 100 }, own, enemy)).toBe(6);
  });

  it('sit in two rotationally symmetric pairs on a procedural map, clear of the objectives', () => {
    for (const mode of ['linear-cp', 'koth']) {
      const map = proceduralMap(mode, 4);
      const sites = placeVillages(map);
      expect(sites).toHaveLength(4);
      for (let i = 0; i < 4; i += 2) {
        const [a, b] = [sites[i]!, sites[i + 1]!];
        expect(b.pos.x).toBeCloseTo(map.bounds.width - a.pos.x, 3);
        expect(b.pos.y).toBeCloseTo(map.bounds.height - a.pos.y, 3);
        expect(a.company.A).toBe(b.company.B);
        expect(a.company.B).toBe(b.company.A);
        expect(a.company.B!).toBeGreaterThan(a.company.A!);
      }
      expect(new Set(sites.map((s) => s.name)).size).toBe(4);
    }
  });

  it('come in the chosen number on a procedural map, the first pairs where the default puts them', () => {
    for (const mode of ['linear-cp', 'escort', 'ctf']) {
      const map = proceduralMap(mode, 11);
      const four = placeVillages(map);
      for (const count of VILLAGE_COUNTS) {
        const sites = placeVillages(map, ['A', 'B'], count);
        expect(sites).toHaveLength(count);
        expectFair(map, sites);
        expect(sites.slice(0, 4)).toEqual(four.slice(0, Math.min(count, 4)));
      }
    }
  });
});

/** Rotational twins with mirrored company sizes, clear of bases and objectives, never on each other. */
function expectFair(map: MapData, sites: readonly VillageSite[]): void {
  const { width: W, height: H } = map.bounds;
  const far = (a: { x: number; y: number }, b: { x: number; y: number }, d: number) => Math.hypot(a.x - b.x, a.y - b.y) > d;
  for (let i = 0; i < sites.length; i += 2) {
    const [a, b] = [sites[i]!, sites[i + 1]!];
    expect(b.pos.x).toBeCloseTo(W - a.pos.x, 3);
    expect(b.pos.y).toBeCloseTo(H - a.pos.y, 3);
    expect(a.company.A).toBe(b.company.B);
    expect(a.company.B).toBe(b.company.A);
  }
  for (const site of sites) {
    for (const zone of spawnZonesOf(map)) expect(far(site.pos, zone.pos, 50)).toBe(true);
    for (const point of capturePointsOf(map)) expect(far(site.pos, point.pos, 34)).toBe(true);
    for (const flag of flagsOf(map)) expect(far(site.pos, flag.home, 34)).toBe(true);
    for (const cart of payloadsOf(map)) for (const p of cart.path) expect(far(site.pos, p, 20)).toBe(true);
    for (const other of sites) if (other !== site) expect(far(site.pos, other.pos, 30)).toBe(true);
  }
  expect(new Set(sites.map((s) => s.name)).size).toBe(sites.length);
}

describe.each([...AUTHORED_MODES])('villages on the fixed %s maps', (mode) => {
  it.each(listAuthoredMaps(mode).map((m) => m.id))('%s fits every offered count fairly', (id) => {
    const map = authoredMap(mode, 0, id)!;
    for (const count of VILLAGE_COUNTS) {
      const sites = placeVillages(map, ['A', 'B'], count);
      expect(sites).toHaveLength(count);
      expectFair(map, sites);
    }
  });
});

describe('a village changing hands on a hidden map', () => {
  function hidden(): Simulation {
    return new Simulation({
      sides: ['A', 'B'],
      world: { width: 200, height: 100 },
      spawnA: { x: 10, y: 50 },
      spawnB: { x: 190, y: 50 },
      reinforcementPool: 10,
      villages: rules(),
      hiddenMap: true,
    });
  }

  it('becomes known to both sides, with its owner, while the ground round it stays unscouted', () => {
    const s = hidden();
    const v = s.villages[0]!;
    expect(s.knowsVillage('B', v)).toBe(false);
    put(s, 'A', 6, v.site.pos);
    run(s, VILLAGE_DEFAULTS.captureSeconds - 0.1);
    expect(v.owner).toBeNull();
    expect(s.knowsVillage('B', v)).toBe(false);
    run(s, 0.2);
    expect(v.owner).toBe('A');
    expect(v.revealed).toBe(true);
    expect(s.knowsVillage('A', v)).toBe(true);
    expect(s.knowsVillage('B', v)).toBe(true);
    expect(s.knows('B', v.site.pos)).toBe(false);
  });

  it('is known from the start on a known map', () => {
    const s = sim();
    expect(s.knowsVillage('B', s.villages[0]!)).toBe(true);
    expect(s.villages[0]!.revealed).toBe(false);
  });
});
