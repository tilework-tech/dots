/**
 * Generates the Thornwood ground — `maps/campaign/thornwood.json` — from the organic
 * terrain toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-thornwood.ts
 *
 * Thornwood is old, thick forest. The west road winds through it from the wood's
 * east edge, where the column forms up, over the Thorn brook at the ford and through
 * the crossroads to the fields west of the wood. Three rides cut down to the road:
 * Hollin ride from the north edge east of the brook, Charcoal ride from the south
 * edge to the crossroads (and on north to the forester's clearing and its tower),
 * Wolfpit ride from the north edge in the west. The brook can also be waded at the
 * stepping stones far south. Nothing else is open: the rides and the road are the
 * only ways through, and the tower's top the only place to see far. The baggage train
 * (a payload cart) stands at the wood edge, its path the road west to the fields, where
 * the marked `west-fields` circle round its end shows the player where it is through.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, openings, rect, regionRect, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
const HEIGHT = 240;
const CROSSROADS: Vec2 = { x: 220, y: 128 };
const WOOD_EDGE: Vec2 = { x: 356, y: 118 };
const HOLLIN_MOUTH: Vec2 = { x: 304, y: 108 };
const WOLFPIT_MOUTH: Vec2 = { x: 140, y: 114 };
const TOWER: Vec2 = { x: 212, y: 60 };
const EAST_END: Vec2 = { x: 404, y: 120 };
/** Where the train's road ends, in the fields west of the wood. */
const TRAIN_END: Vec2 = { x: 40, y: 120 };
/**
 * A moving cart covers about nine world units per second. The marked west fields
 * finish the escort before the end of the full path.
 */
const TRAIN_TICKS = 83 * 60;
/** How near the train a dot must stand to count as with it: about the ring of a company round it. */
const TRAIN_RADIUS = 14;
/** The Wolfpit pickets' post on the road at the wood's west edge, beyond where a road block at the ride's mouth stands. */
const WOLFPIT_PICKET_POST: Vec2 = { x: 90, y: 120 };

const ROAD: Vec2[] = [
  { x: WIDTH, y: 122 }, EAST_END, WOOD_EDGE, { x: 330, y: 112 }, HOLLIN_MOUTH, { x: 280, y: 116 }, { x: 262, y: 122 },
  { x: 240, y: 130 }, CROSSROADS, { x: 186, y: 122 }, { x: 160, y: 116 }, WOLFPIT_MOUTH, { x: 108, y: 120 },
  { x: 70, y: 118 }, { x: 0, y: 120 },
];
const HOLLIN: Vec2[] = [{ x: 318, y: 0 }, { x: 312, y: 30 }, { x: 318, y: 62 }, { x: 306, y: 88 }, HOLLIN_MOUTH];
const CHARCOAL: Vec2[] = [
  { x: 236, y: HEIGHT }, { x: 228, y: 210 }, { x: 238, y: 180 }, { x: 226, y: 154 }, CROSSROADS,
  { x: 216, y: 100 }, TOWER,
];
const WOLFPIT: Vec2[] = [{ x: 122, y: 0 }, { x: 132, y: 30 }, { x: 124, y: 62 }, { x: 138, y: 90 }, WOLFPIT_MOUTH];
/** The drovers' track from the stepping stones up to the road west of the ford. */
const STONES_TRACK: Vec2[] = [{ x: 300, y: 214 }, { x: 274, y: 206 }, { x: 250, y: 196 }, { x: 238, y: 180 }];

const CLEAR: Circle[] = [
  ...along(ROAD, 8),
  ...along(HOLLIN, 6),
  ...along(CHARCOAL, 6),
  ...along(WOLFPIT, 6),
  ...along(STONES_TRACK, 5),
  { ...CROSSROADS, r: 22 },
  { ...WOOD_EDGE, r: 22 },
  { ...TOWER, r: 16 },
  { ...EAST_END, r: 30 },
  { x: 40, y: 120, r: 40 }, // the fields west of the wood
  { x: 20, y: 60, r: 26 },
  { x: 20, y: 180, r: 26 },
];

// The Thorn brook: water from the north edge to the south, crossed at the road ford and the stepping stones.
const brook = chain({
  seed: 91,
  path: [{ x: 270, y: -10 }, { x: 258, y: 50 }, { x: 266, y: 120 }, { x: 256, y: 180 }, { x: 268, y: HEIGHT + 10 }],
  radius: [3, 6],
  meander: 0.2,
  step: 0.8,
  gaps: [
    { near: { x: 264, y: 120 }, width: 10 },
    { near: { x: 262, y: 206 }, width: 8 },
  ],
});
const [FORD, STONES] = openings(brook, 2) as [Vec2, Vec2];

const thornwood = clumps({
  seed: 97,
  area: { x0: 70, y0: 2, x1: 386, y1: 238 },
  spacing: 11,
  scale: 30,
  threshold: 0.12,
  radius: [5, 10],
  keepOut: [...CLEAR, ...brook.map((c) => ({ ...c, r: c.r + 2 }))],
});
// Hedges and field trees in the fields west of the wood; copses east of it.
const fieldTrees = clumps({
  seed: 99,
  area: { x0: 6, y0: 4, x1: 66, y1: 236 },
  spacing: 12,
  scale: 24,
  threshold: 0.62,
  radius: [3, 5],
  keepOut: CLEAR,
});

const hardGround = [...brook];

export const OBSTACLES: Json[] = [
  ...brook.map((c, i) => circle(`brook-${i + 1}`, c, 'water')),
  ...awayFrom(hardGround, thornwood).map((c, i) => circle(`thornwood-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, fieldTrees).map((c, i) => circle(`field-tree-${i + 1}`, c, 'woods')),
  rect('forester-lodge', TOWER.x - 12, TOWER.y + 8, 5, 4, 'warehouse'),
  rect('charcoal-stack', 246, 196, 3, 2, 'cargo-stack'),
  rect('wayside-shrine', CROSSROADS.x + 10, CROSSROADS.y - 14, 2, 2, 'cargo-stack'),
];

const SCENERY: Json[] = [
  label('Thornwood', 300, 230),
  label('Hollin ride', HOLLIN_MOUTH.x + 22, 40),
  label('Charcoal ride', 252, 166),
  label('Wolfpit ride', WOLFPIT_MOUTH.x + 20, 40),
  label('The ford', FORD.x, FORD.y + 16),
  label('Stepping stones', STONES.x + 10, STONES.y + 18),
  label('Crossroads', CROSSROADS.x, CROSSROADS.y + 22),
  label("Forester's tower", TOWER.x, TOWER.y - 20),
  label('Wood edge', WOOD_EDGE.x, WOOD_EDGE.y + 22),
  label('West fields', 40, 96),
];

function units(side: string, name: string, at: readonly Vec2[], extra: Json = {}): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...extra }));
}
const block = (c: Vec2, cols: number, rows: number): Vec2[] => {
  const out: Vec2[] = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) out.push({ x: c.x - (cols - 1) * 2 + k * 4, y: c.y - (rows - 1) * 2 + r * 4 });
  return out;
};

function thornwoodMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'thornwood',
      name: 'Thornwood',
      description:
        'Old, thick forest. The west road winds through it from the wood edge over the Thorn brook at the ford and through the crossroads to the fields west of the wood; Hollin ride, Charcoal ride and Wolfpit ride cut down to it from the north and south edges, and the forester\'s tower stands in a clearing above the crossroads.',
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: CROSSROADS.x - 12, y: CROSSROADS.y }, radius: 8, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 424, y: 122 }, radius: 10, side: 'B' },
      {
        kind: 'payload',
        id: 'baggage',
        path: ROAD.slice(ROAD.indexOf(WOOD_EDGE), ROAD.indexOf(WOLFPIT_MOUTH) + 3).concat([TRAIN_END]),
        progressTicks: TRAIN_TICKS,
        side: 'A',
        radius: TRAIN_RADIUS,
        escortsFollow: true,
      },
      regionRect('ford', FORD.x, FORD.y, 22, 20),
      regionRect('ford-screen', FORD.x, FORD.y, 30, 30),
      regionRect('hollin-head', HOLLIN[0]!.x, 10, 16, 16),
      regionRect('hollin-mouth', HOLLIN_MOUTH.x, HOLLIN_MOUTH.y - 6, 14, 14),
      regionRect('hollin-screen', HOLLIN_MOUTH.x, HOLLIN_MOUTH.y + 4, 24, 24),
      regionRect('charcoal-head', CHARCOAL[0]!.x, HEIGHT - 10, 16, 16),
      regionRect('charcoal-mouth', 228, 150, 14, 14),
      regionRect('wolfpit-head', WOLFPIT[0]!.x, 10, 16, 16),
      regionRect('wolfpit-mouth', WOLFPIT_MOUTH.x, WOLFPIT_MOUTH.y - 6, 14, 14),
      regionRect('east-road', 426, 150, 16, 20),
      regionRect('west-road', 8, 120, 12, 16),
      regionRect('our-reserves', 176, 10, 16, 16),
      // Where a road block at Wolfpit's mouth stands, and the lesson's two markers by it.
      { kind: 'region', id: 'road-block', shape: 'circle', pos: WOLFPIT_MOUTH, radius: 24 },
      // The end of the train's road, drawn for the player: the train inside it is through the wood.
      { kind: 'region', id: 'west-fields', shape: 'circle', pos: TRAIN_END, radius: 10, marked: true, owner: 'A' },
      { kind: 'region', id: 'tower', shape: 'circle', pos: TOWER, radius: 6, vantage: 130 },
      ...units('A', 'wood-edge-company', block({ x: WOOD_EDGE.x + 29, y: WOOD_EDGE.y }, 3, 2), { hp: 18 }),
      ...units('A', 'crossroads-guard', block({ x: CROSSROADS.x - 4, y: CROSSROADS.y }, 2, 2), { hp: 18 }),
      ...units('A', 'hollin-picket', block({ x: HOLLIN_MOUTH.x - 2, y: HOLLIN_MOUTH.y + 4 }, 3, 1)),
      ...units('A', 'wolfpit-picket', block(WOLFPIT_PICKET_POST, 5, 1), { hp: 18 }),
      ...units('A', 'tower-watch', [{ x: TOWER.x - 2, y: TOWER.y }, { x: TOWER.x + 2, y: TOWER.y + 1 }]),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}thornwood.json`, thornwoodMap());
  console.log(`obstacles: ${OBSTACLES.length}; ford ${JSON.stringify(FORD)}, stones ${JSON.stringify(STONES)}`);
}
