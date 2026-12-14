/**
 * Generates the Coldbeck Junction ground — `maps/campaign/rail-junction.json` — from the
 * organic terrain toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-rail-junction.ts
 *
 * Coldbeck, where the border's two lines meet. The north line comes down through a rock
 * cutting in the wooded flank of Coldbeck Hill; the south line crosses the Cold Beck on
 * the viaduct; the two meet at the signal box in the fork and run west as one through the
 * junction and the station. The town has grown along the high street from the road bridge
 * over the beck up to the level crossing: houses packed along wandering streets and lanes.
 * West of the
 * station: the goods yard, the engine shed, and hedged fields and copses.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, openings, rect, regionRect, spanRiver, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
const HEIGHT = 260;
const JUNCTION: Vec2 = { x: 200, y: 130 };
const BOX: Vec2 = { x: 292, y: 130 };
const CROSSING: Vec2 = { x: 178, y: 134 };
const EAST_END: Vec2 = { x: 404, y: 160 };

// The Cold Beck: down from the foot of Coldbeck Hill to the south edge, crossed by the viaduct and the road bridge.
const beck = chain({
  seed: 401,
  path: [{ x: 346, y: 100 }, { x: 356, y: 150 }, { x: 350, y: 200 }, { x: 356, y: HEIGHT + 10 }],
  radius: [5, 8],
  meander: 0.14,
  step: 0.75,
  gaps: [
    { near: { x: 352, y: 191 }, width: 10 }, // the viaduct
    { near: { x: 354, y: 232 }, width: 10 }, // the road bridge
  ],
});
const [VIADUCT, ROAD_BRIDGE] = openings(beck, 2) as [Vec2, Vec2];

const NORTH_LINE: Vec2[] = [{ x: WIDTH, y: 62 }, { x: 372, y: 67 }, { x: 336, y: 86 }, { x: 306, y: 112 }, BOX];
const SOUTH_LINE: Vec2[] = [{ x: WIDTH, y: 196 }, { x: 390, y: 194 }, VIADUCT, { x: 322, y: 166 }, { x: 302, y: 142 }, BOX];
const WEST_LINE: Vec2[] = [BOX, JUNCTION, CROSSING, { x: 120, y: 130 }, { x: 0, y: 130 }];

// The cutting: rock walls either side of the north line where it runs through the hill.
const cutNorth = chain({ seed: 403, path: [{ x: 424, y: 52 }, { x: 372, y: 56 }, { x: 334, y: 74 }, { x: 314, y: 96 }], radius: [3, 5], meander: 0.08, step: 0.8, gaps: [] });
const cutSouth = chain({ seed: 405, path: [{ x: 424, y: 74 }, { x: 376, y: 80 }, { x: 346, y: 98 }, { x: 326, y: 118 }], radius: [3, 5], meander: 0.08, step: 0.8, gaps: [] });

const STREETS: Vec2[][] = [
  [ROAD_BRIDGE, { x: 262, y: 232 }, { x: 222, y: 222 }, { x: 190, y: 206 }, { x: 184, y: 170 }, CROSSING],
  [{ x: 190, y: 188 }, { x: 236, y: 186 }, { x: 290, y: 190 }, { x: 330, y: 188 }],
  [{ x: 262, y: 232 }, { x: 270, y: 200 }, { x: 290, y: 190 }],
  [{ x: 222, y: 222 }, { x: 214, y: 256 }],
  [ROAD_BRIDGE, { x: 400, y: 236 }, { x: WIDTH, y: 232 }],
  [{ x: 372, y: 196 }, EAST_END],
];
const CLEAR: Circle[] = [
  ...along(NORTH_LINE, 6),
  ...along(SOUTH_LINE, 6),
  ...along(WEST_LINE, 7),
  ...STREETS.flatMap((s) => along(s, 5)),
  ...along([{ x: 207, y: 206 }, JUNCTION, { x: 204, y: 101 }], 18),
  ...along([BOX, { x: 268, y: 130 }], 18),
  ...along([JUNCTION, { x: 211, y: 157 }], 18),
  { ...JUNCTION, r: 18 },
  { ...BOX, r: 12 },
  { ...EAST_END, r: 14 },
  { x: 410, y: 222, r: 14 },
  { x: 60, y: 104, r: 14 },
];

const hill = clumps({ seed: 407, area: { x0: 300, y0: 4, x1: 436, y1: 110 }, spacing: 9, scale: 22, threshold: 0.32, radius: [4, 8], keepOut: CLEAR });
const copses = clumps({ seed: 409, area: { x0: 4, y0: 4, x1: 280, y1: 110 }, spacing: 13, scale: 30, threshold: 0.6, radius: [4, 8], keepOut: CLEAR });
const southWest = clumps({ seed: 411, area: { x0: 4, y0: 150, x1: 150, y1: 256 }, spacing: 13, scale: 26, threshold: 0.58, radius: [4, 8], keepOut: CLEAR });
const eastBank = clumps({ seed: 413, area: { x0: 366, y0: 110, x1: 436, y1: 256 }, spacing: 13, scale: 24, threshold: 0.62, radius: [4, 7], keepOut: CLEAR });
const hedges = [
  chain({ seed: 415, path: [{ x: 20, y: 150 }, { x: 70, y: 152 }, { x: 120, y: 148 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.4, width: 8 }] }),
  chain({ seed: 416, path: [{ x: 20, y: 180 }, { x: 22, y: 230 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 8 }] }),
  chain({ seed: 417, path: [{ x: 120, y: 40 }, { x: 160, y: 46 }, { x: 200, y: 90 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.6, width: 8 }] }),
].flat().filter((c) => !CLEAR.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));

/** The town: houses on a jittered grid along the streets, clear of the lines, the streets and each other. */
const rng = new Rng(431);
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
for (let y = 156; y < HEIGHT - 6; y += 10) {
  for (let x = 156; x < 344; x += 10) {
    const hw = 2.5 + rng.next() * 3;
    const hh = 2.5 + rng.next() * 2.5;
    const cx = x + (rng.next() - 0.5) * 4;
    const cy = y + (rng.next() - 0.5) * 4;
    if (rng.next() < 0.25) continue;
    const reach = Math.hypot(hw, hh);
    if (CLEAR.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach - 1)) continue;
    if (beck.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach + 2)) continue;
    if (houses.some((h) => Math.abs(h.x - cx) < h.hw + hw - 1 && Math.abs(h.y - cy) < h.hh + hh - 1)) continue;
    houses.push({ x: Math.round(cx * 2) / 2, y: Math.round(cy * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
  }
}
const hard = [...beck, ...cutNorth, ...cutSouth];

const BECK = beck.map((c, i) => circle(`beck-${i + 1}`, c, 'water'));
const VIADUCT_SPAN = spanRiver({ id: 'viaduct', pos: VIADUCT, width: 24 }, BECK);
const ROAD_SPAN = spanRiver({ id: 'road-bridge', pos: ROAD_BRIDGE, width: 22 }, BECK);

export const OBSTACLES: Json[] = [
  ...BECK,
  ...VIADUCT_SPAN.pieces,
  ...ROAD_SPAN.pieces,
  ...[...cutNorth, ...cutSouth].map((c, i) => circle(`cut-rock-${i + 1}`, c, 'rock')),
  ...awayFrom(hard, hill).map((c, i) => circle(`hill-wood-${i + 1}`, c, 'woods')),
  ...awayFrom(hard, copses).map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
  ...awayFrom(hard, southWest).map((c, i) => circle(`spinney-${i + 1}`, c, 'woods')),
  ...awayFrom(hard, eastBank).map((c, i) => circle(`east-copse-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
  rect('station-north', 150, 114, 26, 4, 'warehouse'),
  rect('station-south', 150, 146, 22, 4, 'warehouse'),
  rect('signal-box', BOX.x + 10, BOX.y - 10, 3, 3, 'stone-wall'),
  rect('engine-shed', 56, 60, 16, 7, 'warehouse'),
  rect('goods-shed', 40, 90, 12, 5, 'warehouse'),
  rect('east-farm', EAST_END.x + 18, EAST_END.y - 6, 4, 8, 'warehouse'),
  // Their camp's tents, either side of the road's end.
  rect('camp-tent-1', EAST_END.x - 10, EAST_END.y - 8, 3, 2.5, 'warehouse'),
  rect('camp-tent-2', EAST_END.x + 10, EAST_END.y + 10, 3, 2.5, 'warehouse'),
];

const SCENERY: Json[] = [
  VIADUCT_SPAN.bridge,
  ROAD_SPAN.bridge,
  { kind: 'rail', points: NORTH_LINE },
  { kind: 'rail', points: SOUTH_LINE },
  { kind: 'rail', points: WEST_LINE },
  // The last trains west, down from the border by the north and south lines in turn, through the
  // junction and the station and away: they run on the mission's `line` clock (a train every 20 s
  // it runs, five in all), each clear of the map before the next is due and the last before the
  // clock runs out at 100 s, and they halt on the track whenever the clock stops.
  { kind: 'train', points: [...NORTH_LINE, ...WEST_LINE.slice(1)], timerId: 'line', firstSeconds: 2, everySeconds: 40, count: 3, travelSeconds: 16 },
  { kind: 'train', points: [...SOUTH_LINE, ...WEST_LINE.slice(1)], timerId: 'line', firstSeconds: 22, everySeconds: 40, count: 2, travelSeconds: 16 },
  { kind: 'rail', points: [{ x: 80, y: 130 }, { x: 96, y: 108 }, { x: 116, y: 108 }] },
  { kind: 'rail', points: [{ x: 60, y: 130 }, { x: 70, y: 100 }, { x: 64, y: 70 }] },
  { kind: 'platform', pos: { x: 150, y: 122 }, width: 50, height: 4 },
  { kind: 'platform', pos: { x: 150, y: 138 }, width: 50, height: 4 },
  label('Coldbeck Junction', JUNCTION.x, JUNCTION.y - 18),
  label('Station', 150, 102),
  label('Signal box', BOX.x, BOX.y - 14),
  label('Engine shed', 56, 46),
  label('Goods yard', 60, 112),
  label('North cutting', 372, 44),
  label('Coldbeck Hill', 396, 20),
  label('Viaduct', VIADUCT.x, VIADUCT.y - 14),
  label('Road bridge', ROAD_BRIDGE.x, ROAD_BRIDGE.y + 16),
  label('High Street', 200, 196),
  label('The line west', 20, 122),
  label('Their bank', 404, 184),
  label('Their camp', EAST_END.x, EAST_END.y - 14),
];

function units(name: string, at: readonly Vec2[]): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side: 'A', role: 'combatant', watch: 12, hp: 28 }));
}
const block = (c: Vec2, cols: number, rows: number): Vec2[] => {
  const out: Vec2[] = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) out.push({ x: c.x - (cols - 1) * 2 + k * 4, y: c.y - (rows - 1) * 2 + r * 4 });
  return out;
};

function railJunctionMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'rail-junction',
      name: 'Coldbeck Junction',
      description:
        "Coldbeck, where the border's two lines meet: the north line down through the rock cutting in Coldbeck Hill, the south line over the viaduct on the Cold Beck, the signal box in the fork, the junction and the station, and the town packed along the high street from the road bridge to the level crossing.",
      scenery: SCENERY,
    },
    entities: [
      { kind: 'capturePoint', id: 'junction', pos: JUNCTION, radius: 22, owner: 'A', requires: { A: ['junction'], B: ['junction'] } },
      { kind: 'capturePoint', id: 'box', pos: BOX, radius: 22, owner: 'A', requires: { A: ['box'], B: ['box'] } },
      { kind: 'capturePoint', id: 'east-end', pos: EAST_END, radius: 8, owner: 'B', capturableBy: [], requires: { A: ['east-end'], B: ['east-end'] } },
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 275, y: 175 }, radius: 12, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 410, y: 222 }, radius: 12, side: 'B' },
      regionRect('north-line', 348, 89, 12, 10),
      regionRect('south-line', 329, 171, 12, 10),
      regionRect('mill-road', 207, 200, 12, 10),
      regionRect('north-cut', 310, 115, 16, 12),
      regionRect('viaduct', VIADUCT.x, VIADUCT.y, 14, 12),
      regionRect('road-bridge', ROAD_BRIDGE.x, ROAD_BRIDGE.y, 14, 12),
      regionRect('bridge-street', 201, 177, 10, 10),
      regionRect('high-street', 190, 206, 10, 10),
      { kind: 'region', id: 'level-crossing', shape: 'circle', pos: CROSSING, radius: 5 },
      { kind: 'region', id: 'junction-yard', shape: 'circle', pos: JUNCTION, radius: 16 },
      { kind: 'region', id: 'signal-yard', shape: 'circle', pos: BOX, radius: 16 },
      { kind: 'region', id: 'box-shell', shape: 'circle', pos: BOX, radius: 12 },
      { kind: 'region', id: 'junction-shell', shape: 'circle', pos: JUNCTION, radius: 12 },
      { kind: 'region', id: 'box-flank', shape: 'circle', pos: { x: 271, y: 130 }, radius: 10 },
      { kind: 'region', id: 'junction-flank', shape: 'circle', pos: { x: 179, y: 130 }, radius: 10 },
      // The west railway and enemy muster yard remain part of Coldbeck's ground.
      regionRect('relief-road', 240, 130, 12, 10),
      regionRect('station', 150, 130, 12, 6),
      regionRect('camp-yard', EAST_END.x, EAST_END.y, 14, 14),
      // The camp's guard, dug in round it.
      ...[0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'unit', id: `camp-guard-${i + 1}`, pos: { x: EAST_END.x - 4 + (i % 3) * 4, y: EAST_END.y - 2 + Math.floor(i / 3) * 4 }, side: 'B', role: 'combatant', guard: 10 })),
      ...units('box-guard', block({ x: BOX.x - 6, y: BOX.y }, 4, 3)),
      ...units('cutting-picket', block({ x: 306, y: 140 }, 2, 3)),
      ...units('viaduct-picket', block({ x: 310, y: 158 }, 2, 2)),
      ...units('junction-company', block(JUNCTION, 4, 2)),
      ...units('crossing-picket', block({ x: 186, y: 172 }, 2, 3)),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}rail-junction.json`, railJunctionMap());
  console.log(`obstacles: ${OBSTACLES.length}; viaduct ${JSON.stringify(VIADUCT)} bridge ${JSON.stringify(ROAD_BRIDGE)}`);
}
