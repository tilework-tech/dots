/**
 * Generates the Corran Moss ground — `maps/campaign/corran.json`. The JSON is what ships;
 * rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-corran.ts
 *
 * Corran Moss is a broad bog between Corran farm in the east and the sea on the west edge.
 * The moss is crossed by two causeways: the north causeway, long and open, and the south
 * causeway, shorter, over Sallow ford in its middle. From the farm a lane runs west to a
 * fork where the causeways part. On the far side the south causeway comes straight to the
 * quay at the south end of the shore, and the north causeway runs a long way down the shore
 * to it; the boat comes in to the quay from beyond the south-west. Moor
 * roads come in over the north edge either side of the moss and over the south edge east
 * of it, and the high road behind the farm over the east edge. Each causeway is carried
 * over its last stretch of moss on planks, which can be pulled up. Corran Law, north of
 * the farm, and the Ardmore watch on the west shore look out over the roads, each with a
 * keeper's cottage; Ruthven mill stands south-east of the farm, ringed by their horse.
 */

import { fileURLToPath } from 'node:url';
import { along, boatRun, circle, label, rect, regionRect, spanRiver, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 400;
const HEIGHT = 240;
const FARM: Vec2 = { x: 352, y: 120 };
const FORK: Vec2 = { x: 306, y: 120 };
const QUAY: Vec2 = { x: 34, y: 196 };
const SHORE: Vec2 = { x: 52, y: 150 };
const FORD: Vec2 = { x: 200, y: 182 };
/** Where each causeway leaves the firm ground, east and west. */
const NORTH_EAST: Vec2 = { x: 284, y: 60 };
const NORTH_WEST: Vec2 = { x: 116, y: 60 };
const SOUTH_EAST: Vec2 = { x: 284, y: 182 };
const SOUTH_WEST: Vec2 = { x: 116, y: 182 };
/** The lookouts: Corran Law over the east, the Ardmore watch over the west shore. */
const LAW: Vec2 = { x: 362, y: 62 };
const ARDMORE: Vec2 = { x: 46, y: 92 };
/** Ruthven mill, where ten of ours are pinned. */
const MILL: Vec2 = { x: 366, y: 196 };
/** The planks over each causeway's last stretch of moss. */
const NORTH_PLANKS: Vec2 = { x: 134, y: 60 };
const SOUTH_PLANKS: Vec2 = { x: 134, y: 182 };
/**
 * How far west of a causeway's planks the men pulling them stand: on the planks' west half and the
 * bank, so when the span comes up they are on the marshal's side of the gap, not stranded east of it.
 */
const PULL_WEST = 10;
/** The marshal's bodyguard rule: two of ours within this of his litter keep every blow off him. */
const SHIELD = { radius: 10, guards: 2 };
/** The moss lies between these, east to west. */
const MOSS_X0 = 124;
const MOSS_X1 = 276;

/** The boat: it lies at the quay from `castOff - moored` until it casts off. */
const BOAT = { castOff: 150, moored: 45, sail: 15 };

const LANE: Vec2[] = [{ x: WIDTH, y: 120 }, FARM, FORK];
const NORTH_CAUSEWAY: Vec2[] = [FORK, { x: 296, y: 84 }, NORTH_EAST, NORTH_WEST, { x: 90, y: 78 }, SHORE, QUAY];
const SOUTH_CAUSEWAY: Vec2[] = [FORK, { x: 296, y: 158 }, SOUTH_EAST, FORD, SOUTH_WEST, { x: 84, y: 190 }, QUAY];
const MOOR_ROADS: Vec2[][] = [
  [{ x: 320, y: 0 }, { x: 304, y: 40 }, NORTH_EAST],
  [{ x: 320, y: HEIGHT }, { x: 304, y: 204 }, SOUTH_EAST],
  [{ x: 80, y: 0 }, { x: 92, y: 40 }, NORTH_WEST],
];

const MILL_LANE: Vec2[] = [FARM, { x: 368, y: 160 }, MILL];
const LAW_PATH: Vec2[] = [FARM, { x: 358, y: 92 }, LAW];

const ROADS = [LANE, NORTH_CAUSEWAY, SOUTH_CAUSEWAY, MILL_LANE, LAW_PATH, ...MOOR_ROADS];

/** The causeways' line over the moss, which the bog keeps clear of. */
const CAUSEWAY_CLEAR: Circle[] = [...along([NORTH_EAST, NORTH_WEST], 6), ...along([SOUTH_EAST, FORD, SOUTH_WEST], 6)];

// The moss: solid bog between the causeways and either side of them (north to south, top and
// bottom edge of each block), with ragged pools along its edges.
const MOSS_BLOCKS: readonly (readonly [number, number])[] = [[0, NORTH_EAST.y - 6], [NORTH_EAST.y + 6, SOUTH_EAST.y - 6], [SOUTH_EAST.y + 6, HEIGHT]];
const MOSS: Json[] = MOSS_BLOCKS.map(([y0, y1], i) =>
  rect(`moss-block-${i + 1}`, (MOSS_X0 + MOSS_X1) / 2, (y0 + y1) / 2, (MOSS_X1 - MOSS_X0) / 2, (y1 - y0) / 2, 'water'),
);
/** Whether `p` lies at least `margin` inside one of the solid bog's blocks. */
function insideMoss(p: Vec2, margin: number): boolean {
  if (p.x < MOSS_X0 + margin || p.x > MOSS_X1 - margin) return false;
  return MOSS_BLOCKS.some(([y0, y1]) => p.y >= y0 + margin && p.y <= y1 - margin);
}
const mossEdge = clumps({
  seed: 1311,
  area: { x0: MOSS_X0 - 14, y0: 4, x1: MOSS_X1 + 14, y1: HEIGHT - 4 },
  spacing: 9,
  scale: 18,
  threshold: 0.05,
  radius: [4, 8],
  keepOut: [...CAUSEWAY_CLEAR, ...ROADS.flatMap((r) => along(r, 7))],
}).filter((c) => !insideMoss(c, c.r));
const reeds = clumps({
  seed: 1312,
  area: { x0: MOSS_X0 - 26, y0: 4, x1: MOSS_X1 + 26, y1: HEIGHT - 4 },
  spacing: 13,
  scale: 22,
  threshold: 0.35,
  radius: [3, 5],
  keepOut: [...CAUSEWAY_CLEAR, ...ROADS.flatMap((r) => along(r, 8))],
}).filter((c) => !insideMoss(c, c.r));

/** The planks: a deck over each causeway's gap, and the moss that closes it when they are up. */
const PLANKS = (['north', 'south'] as const).map((side) =>
  spanRiver({ id: `${side}-planks`, pos: side === 'north' ? NORTH_PLANKS : SOUTH_PLANKS, width: 16, angle: 0, closedBy: `${side}-planks-span` }, MOSS),
);

const CLEAR: Circle[] = [
  ...ROADS.flatMap((r) => along(r, 9)),
  { ...LAW, r: 18 },
  { ...ARDMORE, r: 16 },
  { ...MILL, r: 34 },
  { x: (MOSS_X0 + MOSS_X1) / 2, y: 120, r: 100 },
  { ...FARM, r: 28 },
  { ...FORK, r: 14 },
  { ...QUAY, r: 18 },
  { ...SHORE, r: 14 },
];
const wood = clumps({
  seed: 1313,
  area: { x0: 24, y0: 4, x1: WIDTH - 4, y1: HEIGHT - 4 },
  spacing: 12,
  scale: 34,
  threshold: 0.3,
  radius: [5, 9],
  keepOut: CLEAR,
}).filter((c) => c.x < MOSS_X0 - 30 || c.x > MOSS_X1 + 30);

/** Ruthven mill: the mill house and its byre. */
const MILL_BUILDINGS: Json[] = [rect('mill-house', MILL.x + 4, MILL.y + 14, 8, 4, 'warehouse'), rect('mill-byre', MILL.x + 12, MILL.y + 4, 3, 4, 'warehouse')];

/** Corran farm: the house, the byre and the barn round the yard. */
const FARM_BUILDINGS: Json[] = [
  rect('farm-house', FARM.x + 14, FARM.y - 18, 7, 4, 'warehouse'),
  rect('farm-byre', FARM.x + 22, FARM.y + 4, 4, 8, 'warehouse'),
  rect('farm-barn', FARM.x + 6, FARM.y + 20, 8, 4, 'warehouse'),
];

export const OBSTACLES: Json[] = [
  rect('sea', 10, HEIGHT / 2, 10, HEIGHT / 2 + 2, 'water'),
  rect('quay-head', 22, QUAY.y, 2, 10, 'warehouse'),
  ...MOSS,
  ...mossEdge.map((c, i) => circle(`moss-${i + 1}`, c, 'water')),
  ...reeds.map((c, i) => circle(`reeds-${i + 1}`, c, 'reeds')),
  ...wood.map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
  ...FARM_BUILDINGS,
  ...MILL_BUILDINGS,
  rect('law-tower', LAW.x + 8, LAW.y - 8, 3, 3, 'tower'),
  rect('ardmore-tower', ARDMORE.x - 8, ARDMORE.y + 8, 3, 3, 'tower'),
  ...PLANKS.flatMap((p) => p.pieces),
];

const SCENERY: Json[] = [
  label('Corran Moss', 200, 120),
  label('Corran farm', FARM.x, FARM.y - 32),
  label('The north causeway', 240, NORTH_EAST.y),
  label('The south causeway', 250, SOUTH_EAST.y),
  label('Sallow ford', FORD.x, FORD.y),
  label('The quay', QUAY.x + 12, QUAY.y + 18),
  label('Corran Law', LAW.x, LAW.y + 12),
  label('Ardmore watch', ARDMORE.x + 4, ARDMORE.y + 12),
  label('Ruthven mill', MILL.x, MILL.y - 30),
  label('The planks', NORTH_PLANKS.x, NORTH_PLANKS.y - 12),
  label('The planks', SOUTH_PLANKS.x, SOUTH_PLANKS.y + 12),
  { kind: 'cottage', pos: { x: LAW.x - 16, y: LAW.y - 4 }, width: 14, height: 10 },
  { kind: 'cottage', pos: { x: ARDMORE.x - 12, y: ARDMORE.y - 14 }, width: 14, height: 10 },
  ...PLANKS.map((p) => p.bridge),
  ...boatRun({ course: [{ x: 10, y: HEIGHT + 30 }, { x: 10, y: QUAY.y }], timerId: 'boat', castOff: BOAT.castOff, moored: BOAT.moored, sail: BOAT.sail }),
];

/** The ford's picket, dug in across the south causeway. */
function picketAt(c: Vec2, count: number): Json[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'unit',
    id: `picket-${i + 1}`,
    pos: { x: c.x - 4 + (i % 3) * 4, y: c.y - 3 + Math.floor(i / 3) * 6 },
    side: 'B',
    role: 'combatant',
    guard: 14,
  }));
}

/** Ten of ours dug in at the mill, and their horse dug in round it out of reach of them. */
function millAt(c: Vec2): Json[] {
  const garrison = Array.from({ length: 10 }, (_, i) => ({
    kind: 'unit',
    id: `mill-${i + 1}`,
    pos: { x: c.x - 8 + (i % 5) * 4, y: c.y - 2 + Math.floor(i / 5) * 4 },
    side: 'A',
    role: 'combatant',
    guard: 6,
  }));
  const ring = Array.from({ length: 7 }, (_, i) => {
    const a = Math.PI * (0.75 + (i * 1.5) / 6);
    return { kind: 'unit', id: `ring-${i + 1}`, pos: { x: Math.round(c.x + 26 * Math.cos(a)), y: Math.round(c.y + 26 * Math.sin(a)) }, side: 'B', role: 'combatant', guard: 8 };
  });
  return [...garrison, ...ring];
}

/** The marshal on his litter, and the escort round him in the farmyard. */
function partyAt(c: Vec2, count: number): Json[] {
  return [
    { kind: 'unit', id: 'marshal', pos: { ...c }, side: 'A', role: 'civilian', shield: SHIELD },
    ...Array.from({ length: count }, (_, i) => ({
      kind: 'unit',
      id: `escort-${i + 1}`,
      pos: { x: c.x - 12 + (i % 6) * 4, y: c.y - 10 + Math.floor(i / 6) * 4 + (Math.floor(i / 6) >= 2 ? 8 : 0) },
      side: 'A',
      role: 'combatant',
    })),
  ];
}

function corranMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'corran',
      name: 'Corran Moss',
      description:
        'A broad bog between Corran farm in the east and the sea on the west edge, crossed by the long north causeway and the shorter south causeway over Sallow ford; on the far side both come down the shore to the quay. Moor roads come in over the north edge either side of the moss and over the south edge east of it, and the high road over the east edge behind the farm. Each causeway crosses its last stretch of moss on planks that can be pulled up; Corran Law and the Ardmore watch look out over the roads, and Ruthven mill stands south-east of the farm.',
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: FARM, radius: 8, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: WIDTH - 8, y: 120 }, radius: 8, side: 'B' },
      regionRect('farm', FARM.x, FARM.y, 36, 32),
      regionRect('fork', FORK.x, FORK.y, 16, 16),
      regionRect('north-causeway-east', NORTH_EAST.x, NORTH_EAST.y, 12, 12),
      regionRect('north-causeway-west', NORTH_WEST.x, NORTH_WEST.y, 12, 12),
      regionRect('south-causeway-east', SOUTH_EAST.x, SOUTH_EAST.y, 12, 12),
      regionRect('south-causeway-west', SOUTH_WEST.x, SOUTH_WEST.y, 12, 12),
      regionRect('ford', FORD.x, FORD.y, 16, 12),
      regionRect('north-planks', NORTH_PLANKS.x - PULL_WEST, NORTH_PLANKS.y, 16, 12),
      regionRect('south-planks', SOUTH_PLANKS.x - PULL_WEST, SOUTH_PLANKS.y, 16, 12),
      regionRect('west-shore', MOSS_X0 / 2 - 1, HEIGHT / 2, MOSS_X0 - 2, HEIGHT),
      { kind: 'region', id: 'corran-law', shape: 'circle', pos: LAW, radius: 5, vantage: 150 },
      { kind: 'region', id: 'ardmore-watch', shape: 'circle', pos: ARDMORE, radius: 5, vantage: 130 },
      regionRect('mill', MILL.x, MILL.y, 64, 56),
      // The garrison's posts and as far as each may go from his post.
      regionRect('mill-yard', MILL.x, MILL.y + 2, 22, 12),
      wayOut(regionRect('quay', QUAY.x, QUAY.y, 16, 16)),
      // The roads in over the edges, where the horse come on.
      regionRect('moor-north-east', 320, 6, 16, 12),
      regionRect('moor-south-east', 320, HEIGHT - 6, 16, 12),
      regionRect('moor-north-west', 80, 6, 16, 12),
      regionRect('high-road', WIDTH - 6, 120, 12, 16),
      ...partyAt(FARM, 24),
      ...picketAt(FORD, 8),
      ...millAt(MILL),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}corran.json`, corranMap());
  console.log(`obstacles: ${OBSTACLES.length}`);
}
