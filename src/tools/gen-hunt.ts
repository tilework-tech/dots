/**
 * Regenerates the ground of The Hunt — `maps/campaign/hunt.json` — keeping everything
 * authored on the map: the outpost's palisade and buildings, the lodge and the woodpile,
 * the hunters, the deer, and every region. What it rewrites — the stream (`stream-*`), the
 * Kingswood (`wood-*`) and the crest of the ridge (`crest-*`) — is the ground around them,
 * so rerunning it is safe:
 *
 *   npx tsx src/tools/gen-hunt.ts
 *
 * The outpost's hunting ground. West of the stream: the outpost, its fields and the
 * hunting lodge. The stream winds down the map, crossed at the north ford, the bridge and
 * the south ford. East of it the Kingswood — stands of trees with glades and rides between
 * them, where the herd grazes — runs up to the crest of the border ridge, broken only at the
 * road cut; round the crest's north end, the lookout looks over the border.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, spanRiver, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const MAP_FILE = new URL('../../maps/campaign/hunt.json', import.meta.url);
const HEIGHT = 240;
/** Terrain this tool writes, and the hand-laid pieces it replaced. */
const TERRAIN = /^(stream|wood|crest)(-[a-z]+)?(-\d+)?$/;

// The stream, winding from the north edge to the south, crossed at the north ford, the bridge and the south ford.
const stream = chain({
  seed: 531,
  path: [{ x: 134, y: -10 }, { x: 126, y: 70 }, { x: 134, y: 120 }, { x: 124, y: 170 }, { x: 132, y: HEIGHT + 10 }],
  radius: [4, 6],
  meander: 0.14,
  step: 0.75,
  gaps: [
    { near: { x: 130, y: 37 }, width: 12 },
    { near: { x: 130, y: 119 }, width: 14 },
    { near: { x: 130, y: 199 }, width: 12 },
  ],
});

// The crest: a ragged line of rock from the south edge up to the north shoulder, broken at the road cut.
const crest = chain({
  seed: 533,
  path: [{ x: 336, y: 60 }, { x: 330, y: 100 }, { x: 338, y: 120 }, { x: 332, y: 180 }, { x: 338, y: HEIGHT + 8 }],
  radius: [6, 9],
  meander: 0.12,
  step: 0.7,
  gaps: [{ near: { x: 338, y: 120 }, width: 14 }],
});

/** The deer's grazing grounds and the rides through the wood, kept open. */
const DEER: Vec2[] = [
  { x: 194, y: 58 }, { x: 222, y: 68 }, { x: 222, y: 184 }, { x: 268, y: 216 },
  { x: 278, y: 121 }, { x: 262, y: 50 }, { x: 304, y: 52 }, { x: 318, y: 66 },
];
const OPEN: Circle[] = [
  { x: 198, y: 178, r: 26 },
  { x: 249, y: 153, r: 26 },
  ...DEER.map((d) => ({ ...d, r: 16 })),
  ...along([{ x: 130, y: 119 }, { x: 220, y: 116 }, { x: 338, y: 120 }, { x: 366, y: 90 }], 7),
  ...along([{ x: 130, y: 37 }, { x: 220, y: 50 }, { x: 320, y: 40 }, { x: 340, y: 40 }], 7),
  ...along([{ x: 130, y: 199 }, { x: 230, y: 190 }, { x: 300, y: 160 }, { x: 338, y: 120 }], 6),
  { x: 340, y: 40, r: 16 },
  { x: 360, y: 20, r: 16 },
];
const kingswood = clumps({ seed: 535, area: { x0: 144, y0: 4, x1: 322, y1: 236 }, spacing: 12, scale: 26, threshold: 0.48, radius: [5, 10], keepOut: OPEN });
const hard = [...stream, ...crest];

const TERRAIN_OBSTACLES: Json[] = [
  ...stream.map((c, i) => circle(`stream-${i + 1}`, c, 'water')),
  ...crest.map((c, i) => circle(`crest-${i + 1}`, c, 'rock')),
  ...awayFrom(hard, kingswood).map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
];

function huntMap(): Json {
  const shipped = JSON.parse(readFileSync(fileURLToPath(MAP_FILE), 'utf8')) as { entities: Json[]; presentation: { scenery: Json[] } } & Json;
  const authored = shipped.entities.filter((e) => !(e.kind === 'obstacle' && TERRAIN.test(String(e.id))));
  // The bridge is laid over the stream where it stands; its banks are terrain (`stream-bank-<n>`).
  const banks: Json[] = [];
  const scenery = shipped.presentation.scenery.map((s) => {
    if (s.kind !== 'bridge') return s;
    const laid = spanRiver({ id: 'stream', pos: s.pos as Vec2, width: s.width as number }, TERRAIN_OBSTACLES);
    banks.push(...laid.pieces);
    return laid.bridge;
  });
  return { ...shipped, presentation: { ...shipped.presentation, scenery }, entities: [...authored, ...TERRAIN_OBSTACLES, ...banks] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  write(fileURLToPath(MAP_FILE), huntMap());
  console.log(`terrain: ${TERRAIN_OBSTACLES.length}`);
}
