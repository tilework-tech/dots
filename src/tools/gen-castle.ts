/**
 * Generates Kingsgate — `maps/campaign/castle.json` — the whole map: the castle, the
 * countryside and the three siege camps. The JSON is what ships; rerun this only to change
 * the ground:
 *
 *   npx tsx src/tools/gen-castle.ts
 *
 * The king's castle stands moated in the middle of its lands: a square curtain wall with a
 * tower at each corner and a gate in each side — north, east and south over bridges onto the
 * roads, west onto the King's road — and beside each of the three road gates a postern onto
 * the berm between the wall and the moat. Inside: the keep in the middle, the granary, the
 * barracks, the chapel and the stables. Round it the king's own ground: the home farm's
 * fields to the north-west, the town strung along the east road, the mill lands to the
 * south-east with the mill stream, and the wild wood to the west, through which the King's
 * road runs in from the west edge. The besiegers have pitched three palisaded camps, each
 * with its back on a map edge where its road comes in and its gate towards the castle: one
 * north beside the north road, the big one east below the town road, a small one south-west.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, rect, regionRect, spanRiver, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 560;
const HEIGHT = 380;
const KEEP: Vec2 = { x: 280, y: 190 };

/** The curtain wall's lines, and where each gate and postern opens in it. */
const WALL = { north: 140, south: 240, west: 220, east: 340 };
const GATE_HALF = 6;
const POSTERN_HALF = 2.5;
type Gate = 'north' | 'east' | 'south' | 'west';
const GATE_AT: Record<Gate, Vec2> = {
  north: { x: KEEP.x, y: WALL.north },
  east: { x: WALL.east, y: KEEP.y },
  south: { x: KEEP.x, y: WALL.south },
  west: { x: WALL.west, y: KEEP.y },
};
const POSTERN_AT: Record<Exclude<Gate, 'west'>, Vec2> = {
  north: { x: 254, y: WALL.north },
  east: { x: WALL.east, y: 164 },
  south: { x: 306, y: WALL.south },
};
/** The moat runs 13 outside the wall; the berm between them is where rams stand at a gate. */
const MOAT_OUT = 13;
/** Where each gate's bridge crosses the moat, its foot on the berm, and its yard inside. */
const OUT: Record<Gate, Vec2> = { north: { x: 0, y: -1 }, east: { x: 1, y: 0 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 } };
const off = (p: Vec2, d: Vec2, by: number): Vec2 => ({ x: p.x + d.x * by, y: p.y + d.y * by });
const BRIDGE = (g: Gate): Vec2 => off(GATE_AT[g], OUT[g], MOAT_OUT);
const FOOT = (g: Gate): Vec2 => off(GATE_AT[g], OUT[g], 6);
const YARD = (g: Gate): Vec2 => off(GATE_AT[g], OUT[g], -10);
/** The roads in to each gate, from the map edge. */
const ROAD_HEAD: Record<Exclude<Gate, 'west'>, Vec2> = { north: { x: 280, y: 96 }, east: { x: 388, y: 190 }, south: { x: 280, y: 286 } };

/** The berm under the curtain sections sappers mine: the north wall west of the postern (`wall-north-1`) and the east wall south of the gate (`wall-east-3`). */
const SAPS: readonly { id: 'nw' | 'se'; foot: Vec2 }[] = [
  { id: 'nw', foot: { x: 236, y: WALL.north - 6 } },
  { id: 'se', foot: { x: WALL.east + 6, y: 222 } },
];
/** Each camp's ram park, out beyond its gate towards the castle. */
const RAM_PARK: Record<'north' | 'east' | 'south', Vec2> = { north: { x: 380, y: 100 }, east: { x: 450, y: 268 }, south: { x: 202, y: 290 } };

/** The three camps: the yard at the heart of each, its palisade, its gate, where its road comes in at the edge, and its tents. */
interface Camp {
  yard: Vec2;
  /** The palisade's sides (the side on the map edge is left open to it). */
  west: number;
  east: number;
  north: number;
  south: number;
  gate: Vec2;
  road: Vec2;
  guards: number;
  tents: Vec2[];
}
const CAMPS: Record<'north' | 'east' | 'south', Camp> = {
  north: {
    yard: { x: 405, y: 38 },
    west: 362, east: 450, north: 0, south: 76,
    gate: { x: 395, y: 80 },
    road: { x: 405, y: 3 },
    guards: 8,
    tents: [14, 28, 52, 64].flatMap((y) => [372, 386, 424, 438].map((x) => ({ x, y }))),
  },
  east: {
    yard: { x: 520, y: 295 },
    west: 474, east: WIDTH, north: 250, south: 342,
    gate: { x: 470, y: 290 },
    road: { x: WIDTH - 3, y: 295 },
    guards: 10,
    tents: [262, 275, 315, 328].flatMap((y) => [490, 503, 537, 550].map((x) => ({ x, y }))),
  },
  south: {
    yard: { x: 160, y: 348 },
    west: 120, east: 202, north: 312, south: HEIGHT,
    gate: { x: 182, y: 308 },
    road: { x: 160, y: HEIGHT - 3 },
    guards: 6,
    tents: [326, 342, 358].flatMap((y) => [132, 188].map((x) => ({ x, y }))).concat([{ x: 150, y: 368 }, { x: 172, y: 368 }]),
  },
};

/** The townsfolk's ways in: where each party comes on at the edge, the village it comes through, and its gate. */
const TOWNSFOLK_ROADS = {
  farm: { edge: { x: 196, y: 4 }, village: { x: 200, y: 46 }, gate: 'north' as const },
  town: { edge: { x: WIDTH - 4, y: 190 }, village: { x: 470, y: 190 }, gate: 'east' as const },
  mill: { edge: { x: 362, y: HEIGHT - 4 }, village: { x: 356, y: 326 }, gate: 'south' as const },
};
const KINGS_ROAD: Vec2[] = [{ x: 0, y: 190 }, { x: 110, y: 190 }, BRIDGE('west')];
const BAILEY: Vec2 = { x: 248, y: 190 };

const ROADS: Vec2[][] = [
  [{ x: 280, y: 0 }, BRIDGE('north')],
  [{ x: WIDTH, y: 190 }, BRIDGE('east')],
  [{ x: 280, y: HEIGHT }, BRIDGE('south')],
  KINGS_ROAD,
  [TOWNSFOLK_ROADS.farm.edge, TOWNSFOLK_ROADS.farm.village, ROAD_HEAD.north],
  [TOWNSFOLK_ROADS.mill.edge, TOWNSFOLK_ROADS.mill.village, ROAD_HEAD.south],
  ...(['north', 'east', 'south'] as const).map((c) => [CAMPS[c].gate, ROAD_HEAD[c]]),
];

function wallPieces(id: string, fixed: number, from: number, to: number, gaps: readonly [number, number][], horizontal: boolean): Json[] {
  const cuts = [from, ...gaps.flat(), to];
  const out: Json[] = [];
  for (let i = 0; i < cuts.length; i += 2) {
    const [a, b] = [cuts[i]!, cuts[i + 1]!];
    const mid = (a + b) / 2;
    const half = (b - a) / 2;
    out.push(horizontal ? rect(`${id}-${i / 2 + 1}`, mid, fixed, half, 2, 'stone-wall') : rect(`${id}-${i / 2 + 1}`, fixed, mid, 2, half, 'stone-wall'));
  }
  return out;
}
const gap = (at: number, half: number): [number, number] => [at - half, at + half];

const CASTLE: Json[] = [
  ...wallPieces('wall-north', WALL.north, WALL.west - 2, WALL.east + 2, [gap(POSTERN_AT.north.x, POSTERN_HALF), gap(KEEP.x, GATE_HALF)], true),
  ...wallPieces('wall-south', WALL.south, WALL.west - 2, WALL.east + 2, [gap(KEEP.x, GATE_HALF), gap(POSTERN_AT.south.x, POSTERN_HALF)], true),
  ...wallPieces('wall-east', WALL.east, WALL.north - 2, WALL.south + 2, [gap(POSTERN_AT.east.y, POSTERN_HALF), gap(KEEP.y, GATE_HALF)], false),
  ...wallPieces('wall-west', WALL.west, WALL.north - 2, WALL.south + 2, [gap(KEEP.y, GATE_HALF)], false),
  ...[[WALL.west, WALL.north], [WALL.east, WALL.north], [WALL.west, WALL.south], [WALL.east, WALL.south]].map(([x, y], i) => rect(`tower-${i + 1}`, x!, y!, 5, 5, 'stone-wall')),
  // The gates: the three road gates stand open until the townsfolk are in; the west gate is opened for the King's host.
  { ...rect('north-gate', GATE_AT.north.x, GATE_AT.north.y, GATE_HALF, 2, 'stone-wall'), inactive: true },
  { ...rect('south-gate', GATE_AT.south.x, GATE_AT.south.y, GATE_HALF, 2, 'stone-wall'), inactive: true },
  { ...rect('east-gate', GATE_AT.east.x, GATE_AT.east.y, 2, GATE_HALF, 'stone-wall'), inactive: true },
  { ...rect('west-gate', GATE_AT.west.x, GATE_AT.west.y, 2, GATE_HALF, 'stone-wall'), opens: true },
  rect('granary', 241, 159, 11, 7, 'warehouse'),
  rect('barracks', 241, 221, 11, 7, 'warehouse'),
  rect('chapel', 318, 159, 8, 5, 'warehouse'),
  rect('stables', 318, 221, 8, 5, 'warehouse'),
  // The moat, open only under the four bridges.
  rect('moat-north-w', 239, WALL.north - MOAT_OUT, 35, 3, 'water'),
  rect('moat-north-e', 321, WALL.north - MOAT_OUT, 35, 3, 'water'),
  rect('moat-south-w', 239, WALL.south + MOAT_OUT, 35, 3, 'water'),
  rect('moat-south-e', 321, WALL.south + MOAT_OUT, 35, 3, 'water'),
  rect('moat-east-n', WALL.east + MOAT_OUT, 157, 3, 27, 'water'),
  rect('moat-east-s', WALL.east + MOAT_OUT, 223, 3, 27, 'water'),
  rect('moat-west-n', WALL.west - MOAT_OUT, 157, 3, 27, 'water'),
  rect('moat-west-s', WALL.west - MOAT_OUT, 223, 3, 27, 'water'),
];

function palisade(name: string, c: Camp): Json[] {
  const out: Json[] = [];
  const side = (id: string, fixed: number, from: number, to: number, horizontal: boolean, gateAt?: number): void => {
    const cuts = gateAt === undefined ? [[from, to]] : [[from, gateAt - 6], [gateAt + 6, to]];
    cuts.forEach(([a, b], i) => {
      const id2 = cuts.length === 1 ? id : `${id}-${i + 1}`;
      out.push(horizontal ? rect(id2, (a! + b!) / 2, fixed, (b! - a!) / 2, 1, 'fence') : rect(id2, fixed, (a! + b!) / 2, 1, (b! - a!) / 2, 'fence'));
    });
  };
  const gateOn = (s: 'north' | 'south' | 'east' | 'west'): number | undefined => {
    if (s === 'north' || s === 'south') return Math.abs(c.gate.y - c[s]) < 6 ? c.gate.x : undefined;
    return Math.abs(c.gate.x - c[s]) < 6 ? c.gate.y : undefined;
  };
  if (c.north > 0) side(`${name}-palisade-north`, c.north, c.west, c.east, true, gateOn('north'));
  if (c.south < HEIGHT) side(`${name}-palisade-south`, c.south, c.west, c.east, true, gateOn('south'));
  if (c.west > 0) side(`${name}-palisade-west`, c.west, c.north, c.south, false, gateOn('west'));
  if (c.east < WIDTH) side(`${name}-palisade-east`, c.east, c.north, c.south, false, gateOn('east'));
  return [...out, ...c.tents.map((t, i) => rect(`${name}-tent-${i + 1}`, t.x, t.y, 4, 2.5, 'warehouse'))];
}

// The countryside, kept off the castle, the roads, the villages and the camps.
const CLEAR: Circle[] = [
  { ...KEEP, r: 104 },
  ...ROADS.flatMap((r) => along(r, 8)),
  ...Object.values(TOWNSFOLK_ROADS).map((t) => ({ ...t.village, r: 26 })),
  ...Object.values(CAMPS).map((c) => ({ x: (c.west + Math.min(c.east, WIDTH)) / 2, y: (c.north + Math.min(c.south, HEIGHT)) / 2, r: Math.hypot(c.east - c.west, c.south - c.north) / 2 + 8 })),
  { x: 470, y: 190, r: 64 },
];
const woods = clumps({ seed: 507, area: { x0: 4, y0: 4, x1: WIDTH - 4, y1: HEIGHT - 4 }, spacing: 14, scale: 34, threshold: 0.55, radius: [5, 10], keepOut: CLEAR });
const westWood = clumps({ seed: 509, area: { x0: 4, y0: 90, x1: 150, y1: 300 }, spacing: 11, scale: 24, threshold: 0.38, radius: [4, 8], keepOut: CLEAR });

// The mill stream comes down from the south edge past the mill into the millpond.
const stream = chain({ seed: 503, path: [{ x: 420, y: HEIGHT + 8 }, { x: 404, y: 352 }, { x: 386, y: 338 }, { x: 374, y: 334 }], radius: [3, 5], meander: 0.2, step: 0.8, gaps: [] });
const pond = clumps({ seed: 505, area: { x0: 366, y0: 326, x1: 384, y1: 346 }, spacing: 5, scale: 8, threshold: 0, radius: [4, 6], keepOut: [] });
const water = [...stream, ...pond];

// Hedges round the home farm's fields, each broken by a gate.
const HEDGE_LINES: Vec2[][] = [
  [{ x: 140, y: 20 }, { x: 142, y: 76 }, { x: 186, y: 78 }],
  [{ x: 222, y: 78 }, { x: 258, y: 76 }],
  [{ x: 150, y: 96 }, { x: 240, y: 98 }],
];
const roadClear = ROADS.flatMap((r) => along(r, 7));
const hedges = HEDGE_LINES.flatMap((path, i) => chain({ seed: 511 + i, path, radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.6, width: 7 }] }))
  .filter((c) => !roadClear.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));

// The town: houses strung either side of the east road.
const rng = new Rng(517);
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
for (const side of [-1, 1]) {
  for (let x = 410; x < 540; x += 9 + rng.next() * 4) {
    const hw = 3 + rng.next() * 2.5;
    const hh = 3 + rng.next() * 3;
    const y = 190 + side * (12 + hh + rng.next() * 3);
    houses.push({ x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
    if (rng.next() < 0.5) houses.push({ x: Math.round((x + 2) * 2) / 2, y: Math.round((y + side * (hh + 6 + rng.next() * 4)) * 2) / 2, hw: 3, hh: 2.5 });
  }
}

const trees = awayFrom([...water, ...hedges], [...westWood, ...awayFrom(westWood, woods)]);

export const OBSTACLES: Json[] = [
  ...CASTLE,
  ...(['north', 'east', 'south'] as const).flatMap((c) => palisade(`${c}-camp`, CAMPS[c])),
  rect('farmhouse', 176, 36, 8, 6, 'warehouse'),
  rect('barn', 226, 30, 7, 6, 'warehouse'),
  rect('mill', 352, 344, 7, 6, 'warehouse'),
  ...water.map((c, i) => circle(`mill-water-${i + 1}`, c, 'water')),
  ...trees.map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
];

const SCENERY: Json[] = [
  label('The keep', KEEP.x, KEEP.y + 20),
  label('North gate', GATE_AT.north.x + 22, GATE_AT.north.y + 10),
  label('East gate', GATE_AT.east.x - 10, GATE_AT.east.y + 14),
  label('South gate', GATE_AT.south.x + 22, GATE_AT.south.y - 10),
  label('West gate', GATE_AT.west.x - 20, GATE_AT.west.y - 12),
  ...(['north', 'east', 'south'] as const).map((g) => label('Postern', POSTERN_AT[g].x + (g === 'east' ? 18 : 0), POSTERN_AT[g].y + (g === 'north' ? -18 : g === 'south' ? 18 : 0))),
  label('Kingsgate town', 470, 160),
  label('Farms', 186, 12),
  label('Mill', 352, 360),
  label("King's road", 60, 180),
  label('Their north camp', CAMPS.north.yard.x, CAMPS.north.south + 10),
  label('Their east camp', CAMPS.east.yard.x, CAMPS.east.north - 8),
  label('Their south camp', CAMPS.south.yard.x - 10, CAMPS.south.north - 8),
  // The moat's rect pieces meet each deck square, so only the deck is kept: no banks are needed.
  ...(['north', 'south', 'east', 'west'] as const).map((g) => spanRiver({ id: `${g}-bridge`, pos: BRIDGE(g), width: 18,
    ...(g === 'north' || g === 'south' ? { angle: Math.PI / 2 } : {}) }, OBSTACLES.filter((o) => String(o.id).startsWith('moat-'))).bridge),
];

const circleRegion = (id: string, pos: Vec2, radius: number): Json => ({ kind: 'region', id, shape: 'circle', pos, radius });

function units(name: string, side: string, at: readonly Vec2[], guard?: number): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...(guard === undefined ? {} : { guard }) }));
}
/** `n` guards in rows of four, 4 apart, centred on `c`. */
function guardsAt(c: Vec2, n: number): Vec2[] {
  const rows = Math.ceil(n / 4);
  return Array.from({ length: n }, (_, i) => ({ x: c.x - 6 + (i % 4) * 4, y: c.y - (rows - 1) * 2 + Math.floor(i / 4) * 4 }));
}

function castleMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'castle',
      name: 'Kingsgate',
      description:
        "The king's castle on the border road: a moated curtain wall with a gate on each side and a postern beside each road gate, the town, farms and mill round it, the King's road west through the wood, and the besiegers' three camps north, east and south.",
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: KEEP, radius: 8, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: CAMPS.east.yard, radius: 6, side: 'B' },
      ...(['north', 'east', 'south'] as const).map((g) => ({
        kind: 'capturePoint', id: `${g}-gatehouse`, pos: YARD(g), radius: 7, owner: 'A', requires: { A: [`${g}-gatehouse`], B: [`${g}-gatehouse`] },
      })),
      // Each camp's ram park, outside its gate: ours to burn, theirs to hold.
      ...(['north', 'east', 'south'] as const).map((c) => ({
        kind: 'capturePoint', id: `${c}-ram-park`, pos: RAM_PARK[c], radius: 7, owner: 'B', requires: { A: [`${c}-ram-park`], B: [`${c}-ram-park`] }, capturableBy: ['A'],
      })),
      // The keep, drawn as the place the townsfolk are safe the moment they are in it.
      wayOut(circleRegion('keep-hall', KEEP, 12)),
      circleRegion('bailey', BAILEY, 14),
      ...(['north', 'east', 'south', 'west'] as const).flatMap((g) => [
        circleRegion(`${g}-bridge`, BRIDGE(g), 4),
        circleRegion(`${g}-yard`, YARD(g), 4),
        ...(g === 'west' ? [] : [circleRegion(`${g}-berm`, FOOT(g), 14), circleRegion(`${g}-gate-foot`, FOOT(g), 3.5), circleRegion(`${g}-postern`, POSTERN_AT[g], 2), circleRegion(`${g}-road-head`, ROAD_HEAD[g], 6)]),
      ]),
      { ...regionRect('kings-road', 95, 190, 12, 30), owner: 'A', marked: false },
      // Where the archers on the counterscarp aim, inside each road gate: the gatehouse and its yard.
      ...(['north', 'east', 'south'] as const).map((g) => circleRegion(`${g}-gateway`, YARD(g), 16)),
      // The berm under the north-west and south-east curtain, where sappers mine the wall.
      ...SAPS.map((s) => circleRegion(`${s.id}-wall-foot`, s.foot, 3.5)),
      // Where an order rings the sappers once they are at the wall: the foot they mine and the ground round it.
      ...SAPS.map((s) => circleRegion(`${s.id}-sappers`, s.foot, 8)),
      // Out of everyone's way in the corner: the mission tallies each breach here (a dot that comes and goes in one tick).
      circleRegion('breach-tally', { x: 3, y: 3 }, 2),
      circleRegion('kings-road-wood', KINGS_ROAD[1]!, 6),
      ...Object.entries(TOWNSFOLK_ROADS).flatMap(([name, t]) => [
        { ...regionRect(`${name}-road`, name === 'town' ? 465 : t.edge.x, name === 'town' ? 135 : t.edge.y, t.edge.x === WIDTH - 4 ? 8 : 16, t.edge.x === WIDTH - 4 ? 16 : 8), ...(name === 'town' ? { owner: 'A', marked: false } : {}) },
        circleRegion(`${name}-village`, t.village, 6),
      ]),
      ...(['north', 'east', 'south'] as const).flatMap((c) => [
        regionRect(`${c}-camp-yard`, CAMPS[c].yard.x, CAMPS[c].yard.y, 20, 20),
        circleRegion(`${c}-camp-gate`, CAMPS[c].gate, 4),
        regionRect(`${c}-camp-road`, CAMPS[c].road.x, CAMPS[c].road.y, c === 'east' ? 6 : 14, c === 'east' ? 14 : 6),
      ]),
      // The king's own ground, always in our sight.
      { ...regionRect('town', 470, 190, 120, 56), owner: 'A' },
      { ...regionRect('farmland', 200, 50, 120, 70), owner: 'A' },
      { ...regionRect('mill-lands', 356, 330, 90, 60), owner: 'A' },
      ...(['north', 'east', 'south'] as const).flatMap((c) => units(`${c}-camp-guard`, 'B', guardsAt(CAMPS[c].yard, CAMPS[c].guards), 10)),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}castle.json`, castleMap());
  console.log(`obstacles: ${OBSTACLES.length} (trees ${trees.length}, houses ${houses.length})`);
}
