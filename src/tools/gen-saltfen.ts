/**
 * Generates the Saltfen ground — `maps/campaign/saltfen.json` — from the organic terrain
 * toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-saltfen.ts
 *
 * Saltfen, a salt marsh on the coast. Landward: the sea dyke, the farm behind its hedges,
 * the salt pans and copses, and the enemy's camp — a palisaded square of tent lines with its
 * back on the south edge, where their road comes in, and its one gate facing the dyke and the
 * reed wade. Then the marsh — pools, mud channels and reed beds with dry
 * hummocks between them — and through it the main causeway straight to the island, the
 * fishers' path by way of their hamlet on its hummock, and the reed wade in the south,
 * where the creek comes in from the sea. The battery island beyond is ringed by its own
 * ragged shore, broken where each way comes ashore; past it, the open sea and the
 * landing pier.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, rect, regionRect, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 460;
const HEIGHT = 260;
const GUNS: Record<'north' | 'mid' | 'south', Vec2> = { north: { x: 378, y: 60 }, mid: { x: 385, y: 130 }, south: { x: 378, y: 200 } };
const HAMLET: Vec2 = { x: 293, y: 50 };
/** The enemy's camp on the landward side, south-west of the marsh: its yard, where the palisade's east gate opens, and the tent lines. */
const CAMP: Vec2 = { x: 165, y: 206 };
const PALISADE = { west: 123, east: 207, north: 180 };
const GATE: Vec2 = { x: 211, y: 204 };
/** The north gate, facing the farm and the way in from the west edge. */
const NORTH_GATE: Vec2 = { x: 146, y: 176 };
const TENTS: Vec2[] = [192, 222, 240].flatMap((y) => [135, 147, 183, 195].map((x) => ({ x, y })));

/** The ways over the marsh: the main causeway, the fishers' path through the hamlet, the reed wade, and the creek up from the sea. */
const MAIN: Vec2[] = [{ x: 232, y: 130 }, { x: 292, y: 130 }, { x: 350, y: 130 }];
const FISHERS: Vec2[] = [{ x: 236, y: 64 }, { x: 261, y: 50 }, HAMLET, { x: 324, y: 50 }, { x: 352, y: 54 }];
const WADE: Vec2[] = [{ x: 236, y: 184 }, { x: 262, y: 192 }, { x: 296, y: 202 }, { x: 322, y: 196 }, { x: 350, y: 198 }];
const CREEK: Vec2[] = [{ x: 298, y: HEIGHT }, { x: 302, y: 236 }, { x: 296, y: 214 }];

const KEEP_DRY: Circle[] = [
  ...along(MAIN, 6),
  ...along(FISHERS, 5),
  ...along(WADE, 6),
  ...along(CREEK, 6),
  { ...HAMLET, r: 18 },
  { x: 292, y: 197, r: 14 }, // the reed bed's heart
];

// The marsh: dense pools over the whole fen, kept off the ways; what the noise leaves dry are hummocks and mud.
const marsh = clumps({ seed: 457, area: { x0: 244, y0: -4, x1: 336, y1: 264 }, spacing: 7, scale: 18, threshold: 0.4, radius: [5, 8], keepOut: KEEP_DRY });

// The island's shore: ragged chains of water on its west, north, south and east sides, broken where the ways come ashore.
const westShore = chain({
  seed: 433,
  path: [{ x: 338, y: -6 }, { x: 334, y: 60 }, { x: 340, y: 130 }, { x: 334, y: 200 }, { x: 338, y: HEIGHT + 6 }],
  radius: [4, 7],
  meander: 0.12,
  step: 0.75,
  gaps: [
    { near: { x: 336, y: 52 }, width: 10 },
    { near: { x: 338, y: 130 }, width: 12 },
    { near: { x: 336, y: 198 }, width: 12 },
  ],
});
const northShore = chain({ seed: 435, path: [{ x: 336, y: 6 }, { x: 390, y: 2 }, { x: 440, y: 8 }], radius: [5, 8], meander: 0.2, step: 0.8, gaps: [] });
const southShore = chain({ seed: 437, path: [{ x: 336, y: 254 }, { x: 390, y: 258 }, { x: 440, y: 252 }], radius: [5, 8], meander: 0.2, step: 0.8, gaps: [] });
const eastShore = chain({
  seed: 439,
  path: [{ x: 430, y: -6 }, { x: 426, y: 70 }, { x: 432, y: 130 }, { x: 424, y: 200 }, { x: 430, y: HEIGHT + 6 }],
  radius: [5, 8],
  meander: 0.14,
  step: 0.75,
  gaps: [{ near: { x: 430, y: 130 }, width: 8 }],
});
const shores = [...westShore, ...northShore, ...southShore, ...eastShore];
const marshPools = awayFrom(shores, marsh);

// Landward: copses, the farm's hedges (broken) and the salt pans.
const LAND_CLEAR: Circle[] = [
  { x: 40, y: 130, r: 22 },
  { x: 212, y: 130, r: 26 },
  { x: 165, y: 222, r: 54 },
  ...along([GATE, { x: 236, y: 184 }], 6),
  ...along([GATE, { x: 212, y: 130 }], 6),
  ...along([NORTH_GATE, { x: 40, y: 130 }], 6), ...along([{ x: 0, y: 130 }, { x: 232, y: 130 }], 7), ...along([{ x: 212, y: 130 }, { x: 236, y: 64 }], 5), ...along([{ x: 212, y: 130 }, { x: 236, y: 184 }], 5)];
const copses = clumps({ seed: 441, area: { x0: 4, y0: 4, x1: 230, y1: 256 }, spacing: 14, scale: 30, threshold: 0.66, radius: [4, 9], keepOut: LAND_CLEAR });
const hedges = [
  chain({ seed: 443, path: [{ x: 60, y: 96 }, { x: 110, y: 94 }, { x: 160, y: 98 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.6, width: 8 }] }),
  chain({ seed: 444, path: [{ x: 60, y: 164 }, { x: 110, y: 166 }, { x: 160, y: 162 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.3, width: 8 }] }),
].flat();
const saltPans = clumps({ seed: 445, area: { x0: 40, y0: 186, x1: 112, y1: 246 }, spacing: 9, scale: 12, threshold: 0.5, radius: [3, 5], keepOut: LAND_CLEAR });

export const OBSTACLES: Json[] = [
  rect('sea', 450, HEIGHT / 2, 10, HEIGHT / 2 + 2, 'water'),
  ...shores.map((c, i) => circle(`shore-${i + 1}`, c, 'water')),
  ...marshPools.map((c, i) => circle(`marsh-${i + 1}`, c, 'water')),
  ...[{ x: 268, y: 186 }, { x: 284, y: 210 }, { x: 306, y: 188 }, { x: 318, y: 208 }, { x: 276, y: 200 }].map((p, i) => circle(`reeds-${i + 1}`, { ...p, r: 3 }, 'reeds')),
  ...awayFrom(hedges, copses).map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...saltPans.map((c, i) => circle(`salt-pan-${i + 1}`, c, 'water')),
  rect('hamlet-house-1', 280, 36.5, 4, 3.5, 'warehouse'),
  rect('hamlet-house-2', 306, 36.5, 4, 3.5, 'warehouse'),
  rect('hamlet-house-3', 280.5, 64, 4.5, 4, 'warehouse'),
  rect('hamlet-house-4', 305.5, 64, 4.5, 4, 'warehouse'),
  rect('hamlet-nets', 293, 66, 5, 2, 'cargo-stack'),
  ...(['north', 'mid', 'south'] as const).flatMap((g) => [
    rect(`gun-${g}-revetment`, GUNS[g].x - (g === 'mid' ? 14 : 14), GUNS[g].y, 1.5, 9, 'stone-wall'),
    rect(`gun-${g}-shot`, GUNS[g].x + 13.5, GUNS[g].y - 11, 2.5, 2, 'cargo-stack'),
  ]),
  rect('magazine', 405, 130, 5, 8, 'warehouse'),
  rect('hut-north', 405, 90, 8, 5, 'warehouse'),
  rect('hut-south', 405, 170, 8, 5, 'warehouse'),
  rect('landing-pier', 444, 130, 8, 3, 'pier'),
  rect('palisade-north-west', (PALISADE.west + NORTH_GATE.x - 6) / 2, PALISADE.north, (NORTH_GATE.x - 6 - PALISADE.west) / 2, 1, 'fence'),
  rect('palisade-north-east', (NORTH_GATE.x + 6 + PALISADE.east) / 2, PALISADE.north, (PALISADE.east - NORTH_GATE.x - 6) / 2, 1, 'fence'),
  rect('palisade-west', PALISADE.west, (PALISADE.north + HEIGHT) / 2, 1, (HEIGHT - PALISADE.north) / 2, 'fence'),
  rect('palisade-east-north', PALISADE.east, (PALISADE.north + GATE.y - 6) / 2, 1, (GATE.y - 6 - PALISADE.north) / 2, 'fence'),
  rect('palisade-east-south', PALISADE.east, (GATE.y + 6 + HEIGHT) / 2, 1, (HEIGHT - GATE.y - 6) / 2, 'fence'),
  ...TENTS.map((t, i) => rect(`camp-tent-${i + 1}`, t.x, t.y, 4, 2.5, 'warehouse')),
  rect('farm-house', 110, 50, 10, 6, 'warehouse'),
  rect('farm-barn', 132, 68, 6, 8, 'warehouse'),
  rect('sluice-house', 228, 100, 6, 4, 'warehouse'),
];

const SCENERY: Json[] = [
  label('Saltfen', 120, 130),
  label('Sea dyke', 212, 104),
  label('Main causeway', 292, 120),
  label("Fishers' hamlet", HAMLET.x, 76),
  label('Reeds', 292, 176),
  label('Creek', 298, 238),
  label('Salt pans', 76, 184),
  label('The battery', 378, 24),
  label('Magazine', 405, 146),
  label('Their camp', CAMP.x + 22, PALISADE.north - 6),
  { kind: 'paving', pos: { x: 292, y: 130 }, width: 110, height: 8 },
];

function units(name: string, side: string, at: readonly Vec2[], guard?: number): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...(guard === undefined ? {} : { guard }) }));
}
const square = (c: Vec2, d: number): Vec2[] => [
  { x: c.x - d, y: c.y - d },
  { x: c.x + d, y: c.y - d },
  { x: c.x - d, y: c.y + d },
  { x: c.x + d, y: c.y + d },
];

function saltfenMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'saltfen',
      name: 'Saltfen',
      description:
        "A salt marsh on the coast: pools, mud and reed beds between the sea dyke and the battery island, crossed by the main causeway, the fishers' path through their hamlet, and the reed wade where the creek comes in.",
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 172, y: 130 }, radius: 10, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: CAMP.x, y: 236 }, radius: 6, side: 'B' },
      ...(['north', 'mid', 'south'] as const).map((g) => ({
        kind: 'capturePoint',
        id: `gun-${g}`,
        pos: GUNS[g],
        radius: 8,
        owner: 'B',
        requires: { A: [`gun-${g}`], B: [`gun-${g}`] },
      })),
      regionRect('dyke', 212, 130, 40, 40),
      regionRect('main-causeway', 292.5, 130, 85, 12),
      regionRect('north-causeway', 261, 50, 22, 10),
      { kind: 'region', id: 'hamlet', shape: 'circle', pos: HAMLET, radius: 8 },
      regionRect('hamlet-causeway', 324.5, 50, 21, 10),
      regionRect('reeds', 292.5, 197.5, 85, 35),
      ...(['north', 'mid', 'south'] as const).map((g) => ({ kind: 'region', id: `${g}-pit`, shape: 'circle', pos: GUNS[g], radius: 6 })),
      // The landward edge the second company comes on from, and their camp's yard.
      regionRect('relief-road', 8, 130, 14, 40),
      // The corner where each blow on Kingsgate's wall is tallied: a dot on and off again in the same tick.
      regionRect('wall-tally', 4, 4, 4, 4),
      regionRect('camp-yard', CAMP.x, CAMP.y, 20, 20),
      // Their road in from beyond the south edge, and the camp's gate every column goes out by.
      regionRect('camp-road', CAMP.x, HEIGHT - 3, 14, 6),
      { kind: 'region', id: 'camp-gate', shape: 'circle', pos: GATE, radius: 4 },
      { kind: 'region', id: 'camp-north-gate', shape: 'circle', pos: NORTH_GATE, radius: 4 },
      // Pickets dug in at the near ends of the causeway and the fishers' path, in sight of the dyke.
      ...units('causeway-picket', 'B', [{ x: 240, y: 126 }, { x: 240, y: 134 }, { x: 244, y: 130 }], 10),
      ...units('fishers-picket', 'B', [{ x: 252, y: 48 }, { x: 252, y: 54 }], 10),
      ...units('hamlet-guard', 'B', [{ x: 290, y: 47 }, { x: 296, y: 47 }, { x: 293, y: 53 }], 10),
      ...units('post-guard', 'B', square({ x: 343, y: 130 }, 2).map((p) => ({ x: p.x, y: p.y + (p.y < 130 ? -1 : 1) })), 10),
      ...(['north', 'mid', 'south'] as const).flatMap((g) => units(`gun-${g}-guard`, 'B', square(GUNS[g], 3), 13)),
      ...units('reserve', 'B', [398, 402, 406, 410].map((x) => ({ x, y: 112 })).concat([398, 402, 406, 410].map((x) => ({ x, y: 148 })))),
      ...units('reeds-guard', 'B', [{ x: 341, y: 195 }, { x: 341, y: 203 }], 10),
      // The camp's guard, dug in round its yard.
      ...units('camp-guard', 'B', Array.from({ length: 16 }, (_, i) => ({ x: CAMP.x - 6 + (i % 4) * 4, y: CAMP.y - 6 + Math.floor(i / 4) * 4 })), 10),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}saltfen.json`, saltfenMap());
  console.log(`obstacles: ${OBSTACLES.length}; marsh pools ${marshPools.length}`);
}
