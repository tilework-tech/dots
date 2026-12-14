/**
 * Generates the Ravensburg ground — `maps/campaign/ravensburg.json`. The JSON is what
 * ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-ravensburg.ts
 *
 * Ravensburg is the enemy's garrison town, and it grew rather than was planned: four
 * gaols holding our captured men, each a walled yard — the town gaol and the bridewell in
 * the west, the guildhall cells and the stockade in the east — joined by wandering streets
 * and alleys through packed houses, with the cathedral square in the middle (its spire a
 * lookout over the whole town), the west gate (our way in and out) and the barracks by the
 * east gate (theirs). Each gaol's wall is open wherever a street comes in.
 */

import { fileURLToPath } from 'node:url';
import { along, label, rect, regionRect, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
const HEIGHT = 260;

const PLACES: Record<string, Vec2 & { r: number }> = {
  gate: { x: 36, y: 132, r: 18 },
  gaol: { x: 126, y: 52, r: 16 },
  bridewell: { x: 134, y: 208, r: 16 },
  cathedral: { x: 222, y: 130, r: 18 },
  guildhall: { x: 316, y: 58, r: 16 },
  stockade: { x: 322, y: 204, r: 16 },
  barracks: { x: 404, y: 130, r: 18 },
};
const P = PLACES;
const SPIRE: Vec2 = { x: P.cathedral!.x - 12, y: P.cathedral!.y - 12 };

const rng = new Rng(401);

/** A wandering street between two places: the straight line bent by a few random offsets. */
function street(a: Vec2, b: Vec2, wander: number): Vec2[] {
  const out: Vec2[] = [a];
  const n = 4;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const off = (rng.next() - 0.5) * 2 * wander;
    out.push({ x: a.x + dx * t - (dy / len) * off, y: a.y + dy * t + (dx / len) * off });
  }
  out.push(b);
  return out;
}

const STREETS: { path: Vec2[]; half: number }[] = [
  { path: street({ x: 0, y: 132 }, P.gate!, 4), half: 6 },
  { path: street(P.gate!, P.gaol!, 12), half: 5 },
  { path: street(P.gate!, P.bridewell!, 12), half: 5 },
  { path: street(P.gate!, P.cathedral!, 14), half: 6 },
  { path: street(P.gaol!, P.cathedral!, 10), half: 4 },
  { path: street(P.bridewell!, P.cathedral!, 10), half: 4 },
  { path: street(P.cathedral!, P.guildhall!, 12), half: 5 },
  { path: street(P.cathedral!, P.stockade!, 12), half: 5 },
  { path: street(P.gaol!, P.guildhall!, 14), half: 3.5 },
  { path: street(P.bridewell!, P.stockade!, 14), half: 3.5 },
  { path: street(P.guildhall!, P.barracks!, 10), half: 5 },
  { path: street(P.stockade!, P.barracks!, 10), half: 5 },
  { path: street(P.cathedral!, P.barracks!, 12), half: 4 },
  { path: street(P.barracks!, { x: WIDTH, y: 128 }, 4), half: 6 },
];

const GAOLS = ['gaol', 'bridewell', 'guildhall', 'stockade'] as const;
/** Half the side of a gaol's walled square, round its yard and its cell block. */
const WALL = 19;

const CLEAR: Circle[] = [
  ...STREETS.flatMap((s) => along(s.path, s.half + 1)),
  ...Object.values(PLACES).map((q) => ({ x: q.x, y: q.y, r: q.r })),
  ...GAOLS.map((g) => ({ x: P[g]!.x, y: P[g]!.y, r: Math.ceil(WALL * Math.SQRT2) + 2 })),
  { x: 10, y: 132, r: 14 },
  { x: 430, y: 128, r: 14 },
];

/** Houses: rects of varied size on a jittered grid, kept where they clear the streets, the yards and each other. */
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
for (let y = 12; y < HEIGHT - 8; y += 11) {
  for (let x = 20; x < WIDTH - 16; x += 11) {
    const hw = 3 + rng.next() * 3.5;
    const hh = 3 + rng.next() * 3;
    const cx = x + (rng.next() - 0.5) * 4;
    const cy = y + (rng.next() - 0.5) * 4;
    const reach = Math.hypot(hw, hh);
    if (CLEAR.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach - 1)) continue;
    if (houses.some((h) => Math.abs(h.x - cx) < h.hw + hw - 1 && Math.abs(h.y - cy) < h.hh + hh - 1)) continue;
    houses.push({ x: Math.round(cx * 2) / 2, y: Math.round(cy * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
  }
}

type Side = 'north' | 'south' | 'west' | 'east';
/** Where each street into a gaol crosses its wall: the side, the offset along it, and the street's half-width. */
function streetGaps(g: (typeof GAOLS)[number]): { side: Side; at: number; half: number }[] {
  const c = P[g]!;
  const out: { side: Side; at: number; half: number }[] = [];
  for (const s of STREETS) {
    const path = s.path[0] === c ? s.path : s.path[s.path.length - 1] === c ? [...s.path].reverse() : null;
    if (path === null) continue;
    let crossed = false;
    for (let i = 1; i < path.length && !crossed; i++) {
      const [a, b] = [path[i - 1]!, path[i]!];
      for (let t = 0; t <= 1 && !crossed; t += 0.01) {
        const x = a.x + (b.x - a.x) * t - c.x;
        const y = a.y + (b.y - a.y) * t - c.y;
        if (Math.max(Math.abs(x), Math.abs(y)) < WALL) continue;
        crossed = true;
        out.push(Math.abs(x) >= Math.abs(y) ? { side: x > 0 ? 'east' : 'west', at: y, half: s.half } : { side: y > 0 ? 'south' : 'north', at: x, half: s.half });
      }
    }
  }
  return out;
}

/** A gaol's wall: stone on all four sides of its square, open wherever a street comes in. */
function gaolWall(g: (typeof GAOLS)[number]): Json[] {
  const c = P[g]!;
  const gaps = streetGaps(g);
  const out: Json[] = [];
  for (const side of ['north', 'south', 'west', 'east'] as const) {
    const cuts = gaps
      .filter((q) => q.side === side)
      .map((q) => [Math.floor(q.at - Math.max(6, q.half + 1)), Math.ceil(q.at + Math.max(6, q.half + 1))] as const)
      .sort((p, q) => p[0] - q[0]);
    const pieces: [number, number][] = [];
    let from = -WALL - 1;
    for (const [a, b] of cuts) {
      if (a > from) pieces.push([from, a]);
      from = Math.max(from, b);
    }
    if (from < WALL + 1) pieces.push([from, WALL + 1]);
    // Stubs left between two openings would read as rubble, not wall.
    pieces.filter(([a, b]) => b - a >= 4).forEach(([a, b], i) => {
      const id = `${g}-wall-${side}-${i + 1}`;
      const mid = (a + b) / 2;
      const half = (b - a) / 2;
      if (side === 'north' || side === 'south') out.push(rect(id, c.x + mid, c.y + (side === 'north' ? -WALL : WALL), half, 1, 'stone-wall'));
      else out.push(rect(id, c.x + (side === 'west' ? -WALL : WALL), c.y + mid, 1, half, 'stone-wall'));
    });
  }
  return out;
}

/** A gaol's cell block, against the first side of its wall that no street comes in by. */
function cells(g: (typeof GAOLS)[number]): Json {
  const c = P[g]!;
  const side = (['north', 'south', 'west', 'east'] as const).find((s) => !streetGaps(g).some((q) => q.side === s))!;
  const back = WALL - 3;
  if (side === 'north' || side === 'south') return rect(`${g}-cells`, c.x, c.y + (side === 'north' ? -back : back), 8, 2, 'warehouse');
  return rect(`${g}-cells`, c.x + (side === 'west' ? -back : back), c.y, 2, 8, 'warehouse');
}

export const OBSTACLES: Json[] = [
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
  ...GAOLS.flatMap(gaolWall),
  ...GAOLS.map(cells),
  rect('cathedral-nave', P.cathedral!.x + 4, P.cathedral!.y - 26, 11, 5, 'stone-wall'),
  rect('barracks-block', P.barracks!.x + 6, P.barracks!.y - 24, 9, 5, 'stone-wall'),
];

/** The door of a gaol's cell block, on its yard side: where freed men come out. */
function cellDoor(g: (typeof GAOLS)[number]): Json {
  const c = P[g]!;
  const side = (['north', 'south', 'west', 'east'] as const).find((s) => !streetGaps(g).some((q) => q.side === s))!;
  const front = WALL - 7;
  const pos = side === 'north' ? { x: c.x, y: c.y - front } : side === 'south' ? { x: c.x, y: c.y + front }
    : side === 'west' ? { x: c.x - front, y: c.y } : { x: c.x + front, y: c.y };
  return { kind: 'region', id: `${g}-door`, shape: 'circle', pos, radius: 2 };
}

const NAMES: Record<(typeof GAOLS)[number], string> = { gaol: 'Town gaol', bridewell: 'Bridewell', guildhall: 'Guildhall cells', stockade: 'Stockade' };
const SCENERY: Json[] = [
  label('Ravensburg', 220, 250),
  label('West gate', P.gate!.x, P.gate!.y + 24),
  label('Cathedral', P.cathedral!.x, P.cathedral!.y + 24),
  label('Barracks', P.barracks!.x, P.barracks!.y + 26),
  ...GAOLS.map((g) => label(NAMES[g], P[g]!.x, P[g]!.y + WALL + 6)),
  ...Object.values(PLACES).map((q) => ({ kind: 'paving', pos: { x: q.x, y: q.y }, width: q.r * 1.6, height: q.r * 1.6 })),
];

function units(side: string, name: string, at: readonly Vec2[], extra: Json = {}): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...extra }));
}
const ringOf = (c: Vec2, n: number, r: number): Vec2[] =>
  Array.from({ length: n }, (_, i) => ({ x: Math.round(c.x + Math.cos((i / n) * Math.PI * 2) * r), y: Math.round(c.y + Math.sin((i / n) * Math.PI * 2) * r) }));
const block = (c: Vec2, cols: number, rows: number): Vec2[] => {
  const out: Vec2[] = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) out.push({ x: c.x - (cols - 1) * 2 + k * 4, y: c.y - (rows - 1) * 2 + r * 4 });
  return out;
};

/** The raiding party: two companies, in columns and rows, just inside the west gate by the north and south streets. */
const PARTY = { cols: 9, rows: 2 };
const NORTH_COMPANY: Vec2 = { x: 40, y: 116 };
const SOUTH_COMPANY: Vec2 = { x: 40, y: 146 };
/** Each gaol's guard: posts close round the point and further out; the small gaols in the west are lightly held. */
const GUARD: Record<(typeof GAOLS)[number], { inner: number; outer: number }> = {
  gaol: { inner: 5, outer: 0 },
  bridewell: { inner: 5, outer: 0 },
  guildhall: { inner: 8, outer: 0 },
  stockade: { inner: 8, outer: 0 },
};

/** Pickets dug in across the streets between the west and the east gaols, and in the cathedral square. */
const PICKETS: Record<string, Vec2 & { n: number }> = {
  'north-picket': { x: 222, y: 54, n: 4 },
  'square-picket': { x: 232, y: 132, n: 4 },
  'south-picket': { x: 228, y: 207, n: 4 },
};

function ravensburgMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'ravensburg',
      name: 'Ravensburg',
      description:
        "The enemy's garrison town: four walled gaols holding our men — the town gaol and the bridewell in the west, the guildhall cells and the stockade in the east — the cathedral square between them, all joined by wandering streets through packed houses, with the barracks by the east gate.",
      scenery: SCENERY,
    },
    entities: [
      ...GAOLS.map((g) => ({ kind: 'capturePoint', id: g, pos: P[g]!, radius: 10, owner: 'B', capturableBy: ['A'], requires: { A: [g], B: [g] } })),
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 18, y: 132 }, radius: 8, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 420, y: 128 }, radius: 8, side: 'B' },
      wayOut(regionRect('west-gate', 6, 132, 12, 40)),
      regionRect('east-gate', 428, 128, 12, 18),
      regionRect('gate-street', P.gate!.x + 8, P.gate!.y, 16, 16),
      ...GAOLS.map((g) => regionRect(`${g}-yard`, P[g]!.x, P[g]!.y, 22, 22)),
      ...GAOLS.map(cellDoor),
      // The cathedral's south door onto the square: where the watch turns out.
      { kind: 'region', id: 'cathedral-door', shape: 'circle', pos: { x: P.cathedral!.x + 4, y: P.cathedral!.y - 17 }, radius: 2 },
      { kind: 'region', id: 'spire', shape: 'circle', pos: SPIRE, radius: 4, vantage: 'map' },
      // The halves of the town the barracks watch to send its companies where we are fewer, and the
      // corner where prisoners carted off are tallied.
      regionRect('north-town', WIDTH / 2, 54, WIDTH, 108),
      regionRect('south-town', WIDTH / 2, 202, WIDTH, 116),
      regionRect('cart-tally', 8, 254, 8, 6),
      regionRect('square', P.cathedral!.x, P.cathedral!.y, 26, 20),
      ...units('A', 'north-company', block(NORTH_COMPANY, PARTY.cols, PARTY.rows)),
      ...units('A', 'south-company', block(SOUTH_COMPANY, PARTY.cols, PARTY.rows)),
      ...GAOLS.map((g) => units('B', `${g}-guard`, [...ringOf(P[g]!, GUARD[g].inner, 6), ...ringOf(P[g]!, GUARD[g].outer, 12)], { guard: 14 })).flat(),
      ...Object.entries(PICKETS).flatMap(([id, q]) => units('B', id, ringOf(q, q.n, 4), { guard: 12 })),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}ravensburg.json`, ravensburgMap());
  console.log(`obstacles: ${OBSTACLES.length}; houses ${houses.length}`);
}
