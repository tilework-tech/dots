/**
 * Generates the Bracken Roads ground — `maps/campaign/bracken.json` — from the organic
 * terrain toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-bracken.ts
 *
 * Bracken is rough, wooded country behind the enemy's front. Two supply roads come in from
 * their side over the east edge, the north road and the south road, and meet at a
 * crossroads in the west, just short of their forward camp on the west edge. Between the
 * roads, deep in the wood, is the hollow where our band lies up; a track runs from it to
 * each road, and another south from the south road to the edge of the map, our way out. A
 * knoll in the hollow looks out over both roads where they pass it.
 * Elsewhere the wood is thick, broken by glades.
 */

import { fileURLToPath } from 'node:url';
import { along, circle, label, rect, regionRect, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 320;
const HEIGHT = 240;
const CROSSROADS: Vec2 = { x: 76, y: 120 };
const CAMP: Vec2 = { x: 26, y: 120 };
const HOLLOW: Vec2 = { x: 258, y: 121 };
const NORTH_BEND: Vec2 = { x: 258, y: 60 };
const SOUTH_BEND: Vec2 = { x: 258, y: 182 };
const WAY_OUT: Vec2 = { x: 202, y: 190 };

const NORTH_ROAD: Vec2[] = [
  { x: WIDTH, y: 56 }, { x: 292, y: 54 }, NORTH_BEND, { x: 190, y: 54 }, { x: 146, y: 70 },
  { x: 104, y: 100 }, CROSSROADS,
];
const SOUTH_ROAD: Vec2[] = [
  { x: WIDTH, y: 186 }, { x: 292, y: 188 }, SOUTH_BEND, { x: 190, y: 188 }, { x: 146, y: 172 },
  { x: 104, y: 140 }, CROSSROADS,
];
const CAMP_ROAD: Vec2[] = [CROSSROADS, CAMP, { x: 0, y: 120 }];
const NORTH_TRACK: Vec2[] = [HOLLOW, { x: 256, y: 96 }, { x: 246, y: 76 }, NORTH_BEND];
const SOUTH_TRACK: Vec2[] = [HOLLOW, { x: 244, y: 146 }, { x: 250, y: 166 }, SOUTH_BEND];
/** The band's own way in from the east edge to the hollow, where reinforcements come up. */
const EAST_TRACK: Vec2[] = [{ x: WIDTH, y: HOLLOW.y }, { x: 292, y: 120 }, HOLLOW];
const OUT_TRACK: Vec2[] = [SOUTH_BEND, { x: 236, y: 190 }, WAY_OUT, { x: WAY_OUT.x, y: HEIGHT }];

/** Their forward camp's tents, either side of the road in. */
const TENTS: Vec2[] = [
  { x: 14, y: 100 }, { x: 26, y: 100 }, { x: 38, y: 100 }, { x: 20, y: 90 }, { x: 32, y: 90 },
  { x: 14, y: 140 }, { x: 26, y: 140 }, { x: 38, y: 140 }, { x: 20, y: 150 }, { x: 32, y: 150 },
];

const CLEAR: Circle[] = [
  ...along(NORTH_ROAD, 8),
  ...along(SOUTH_ROAD, 8),
  ...along(CAMP_ROAD, 10),
  ...along(NORTH_TRACK, 12),
  ...along(SOUTH_TRACK, 12),
  ...along(EAST_TRACK, 8),
  ...along(OUT_TRACK, 6),
  { ...CROSSROADS, r: 18 },
  { ...CAMP, r: 46 },
  { ...HOLLOW, r: 18 },
  { x: 224, y: 96, r: 24 },
  { x: 224, y: 144, r: 24 },
  { ...NORTH_BEND, r: 36 },
  { x: 208, y: 60, r: 36 },
  { ...SOUTH_BEND, r: 36 },
  { x: 208, y: 182, r: 36 },
  { x: WIDTH - 14, y: 56, r: 16 },
  { x: WIDTH - 14, y: 186, r: 16 },
  // Glades in the wood.
  { x: 170, y: 120, r: 16 },
  { x: 292, y: 120, r: 18 },
  { x: 120, y: 26, r: 14 },
  { x: 150, y: 214, r: 14 },
];

const wood = clumps({
  seed: 1201,
  area: { x0: 4, y0: 4, x1: WIDTH - 4, y1: HEIGHT - 4 },
  spacing: 11,
  scale: 30,
  threshold: 0.12,
  radius: [5, 10],
  keepOut: CLEAR,
});

export const OBSTACLES: Json[] = [
  ...wood.map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
  ...TENTS.map((t, i) => rect(`camp-tent-${i + 1}`, t.x, t.y, 4, 2.5, 'warehouse')),
];

const ROAD_WIDTH = 6;
const TRACK_WIDTH = 3.5;

const SCENERY: Json[] = [
  // Decoration only: the roads and tracks the wood is cleared for. Routes and pathing ignore them.
  { kind: 'road', points: NORTH_ROAD, width: ROAD_WIDTH },
  { kind: 'road', points: SOUTH_ROAD, width: ROAD_WIDTH },
  { kind: 'road', points: CAMP_ROAD, width: ROAD_WIDTH },
  { kind: 'road', points: NORTH_TRACK, width: TRACK_WIDTH },
  { kind: 'road', points: SOUTH_TRACK, width: TRACK_WIDTH },
  { kind: 'road', points: EAST_TRACK, width: TRACK_WIDTH },
  { kind: 'road', points: OUT_TRACK, width: TRACK_WIDTH },
  // Decoration only: the lookout's hut on the knoll, just north of the band's hollow.
  { kind: 'cottage', pos: { x: HOLLOW.x + 8 - 4, y: HOLLOW.y - 13 }, width: 14, height: 10 },
  label('Bracken', 292, 120),
  label('The north road', 300, 42),
  label('The south road', 300, 204),
  label('The hollow', HOLLOW.x, HOLLOW.y + 24),
  label('Knoll', HOLLOW.x + 8, HOLLOW.y - 12),
  label('Crossroads', CROSSROADS.x + 6, CROSSROADS.y + 22),
  label('Their camp', CAMP.x + 4, 78),
  label('Way out', WAY_OUT.x + 26, WAY_OUT.y - 8),
];

function bandAt(c: Vec2, count: number, prefix: string): Json[] {
  return Array.from({ length: count }, (_, i) => ({
    kind: 'unit',
    id: `${prefix}-${i + 1}`,
    pos: { x: c.x - 10 + (i % 6) * 4, y: c.y - 4 + Math.floor(i / 6) * 4 },
    side: 'A',
    role: 'combatant',
    hp: 28,
  }));
}

function brackenMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'bracken',
      name: 'Bracken Roads',
      description:
        "Wooded country behind the enemy's front. Their north and south supply roads come in over the east edge and meet at a crossroads short of their camp on the west edge; tracks run from a hollow in the wood between them to each road, and south to the map's edge.",
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 234, y: 121 }, radius: 7, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: CAMP, radius: 8, side: 'B' },
      regionRect('north-road-east', WIDTH - 8, 56, 12, 16),
      regionRect('south-road-east', WIDTH - 8, 186, 12, 16),
      regionRect('crossroads', CROSSROADS.x, CROSSROADS.y, 16, 16),
      regionRect('camp', CAMP.x, CAMP.y, 30, 30),
      regionRect('camp-gate', 4, CAMP.y, 8, 24),
      regionRect('east-track', WIDTH - 8, HOLLOW.y, 12, 16),
      regionRect('hollow', HOLLOW.x, HOLLOW.y, 24, 16),
      // A knoll in the hollow looks out over both roads where they pass it.
      { kind: 'region', id: 'knoll', shape: 'circle', pos: { x: HOLLOW.x + 8, y: HOLLOW.y }, radius: 5, vantage: 100 },
      { ...regionRect('north-bend', NORTH_BEND.x, NORTH_BEND.y, 32, 28), owner: 'A', marked: false },
      { ...regionRect('north-ambush-west', 208, 60, 32, 28), owner: 'A', marked: false },
      { ...regionRect('south-bend', SOUTH_BEND.x, SOUTH_BEND.y, 32, 28), owner: 'A', marked: false },
      { ...regionRect('south-ambush-west', 208, 182, 32, 28), owner: 'A', marked: false },
      // Each road's two clearings together: a patrol makes for the road with the fewest of ours on it.
      regionRect('north-road-ground', 233, 60, 82, 28),
      regionRect('south-road-ground', 233, 182, 82, 28),
      // Where a patrol digs in at each bend: on the clearing's far edge, off the wagons' road.
      regionRect('north-patrol-post', NORTH_BEND.x, NORTH_BEND.y - 14, 12, 6),
      regionRect('south-patrol-post', SOUTH_BEND.x, SOUTH_BEND.y + 14, 12, 6),
      wayOut(regionRect('way-out', WAY_OUT.x, WAY_OUT.y, 24, 12)),
      ...bandAt({ x: 258, y: 82 }, 12, 'north-band'),
      ...bandAt({ x: 224, y: 96 }, 10, 'north-flank'),
      ...bandAt({ x: 258, y: 158 }, 12, 'south-band'),
      ...bandAt({ x: 224, y: 144 }, 10, 'south-flank'),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}bracken.json`, brackenMap());
  console.log(`obstacles: ${OBSTACLES.length}`);
}
