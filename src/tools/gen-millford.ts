/**
 * Regenerates the ground of Millford — `maps/campaign/millford.json` — keeping everything
 * authored on the map: the town walls and gates, the wharf warehouses, the church and the
 * watermill, every guard, point and region. What it rewrites (`river-*`, `wood-*`,
 * `hedge-*`, `house-*`, and the old `block-*` / `row-*` / `ford-rock` it replaced) is the
 * ground around them, so rerunning it is safe:
 *
 *   npx tsx src/tools/gen-millford.ts
 *
 * Millford is the kingdom's mill town on the river, walled by the enemy. The river winds
 * down the middle of the map, crossed by the north bridge by the watermill, the road
 * bridge onto the wharf, and the south ford. West of it: the farmland our line forms up
 * on, its copses and broken hedges. East of it: the wharf, and behind the walls the town —
 * houses packed along lanes that wander in from every gate to the market square — with a
 * few copses outside the walls.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, openings, rect, spanRiver, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 448;
const HEIGHT = 260;
const PLAZA: Vec2 = { x: 350, y: 130 };
/** Terrain this tool writes, and the hand-laid pieces it replaced. */
const TERRAIN = /^(river|river-bridge-\d+-bank|wood|hedge|house|copse|block-.*|row-north|row-south|ford-rock)(-\d+)*$/;

// The river: winding from the north edge to the south, broken at the north bridge, the road bridge and the ford.
const river = chain({
  seed: 471,
  path: [{ x: 244, y: -10 }, { x: 236, y: 60 }, { x: 244, y: 130 }, { x: 236, y: 200 }, { x: 242, y: HEIGHT + 10 }],
  radius: [7, 9],
  meander: 0.1,
  step: 0.7,
  gaps: [
    { near: { x: 240, y: 49 }, width: 10 },
    { near: { x: 240, y: 130 }, width: 14 },
    { near: { x: 240, y: 200 }, width: 18 },
  ],
});
const [NORTH_BRIDGE, ROAD_BRIDGE, FORD] = openings(river, 3) as [Vec2, Vec2, Vec2];

const rng = new Rng(473);

// West bank: the line's farmland, copses and broken hedges, clear of the roads to each crossing.
const WEST_CLEAR: Circle[] = [
  ...along([{ x: 0, y: 130 }, ROAD_BRIDGE], 9),
  ...along([{ x: 60, y: 130 }, { x: 160, y: 90 }, { x: 214, y: 48 }, NORTH_BRIDGE], 6),
  ...along([{ x: 60, y: 130 }, { x: 160, y: 176 }, FORD], 6),
  { x: 50, y: 130, r: 30 },
  { x: 160, y: 130, r: 18 },
  { x: 214, y: 28, r: 14 },
];
const copses = clumps({ seed: 475, area: { x0: 4, y0: 4, x1: 222, y1: 256 }, spacing: 13, scale: 28, threshold: 0.6, radius: [4, 9], keepOut: WEST_CLEAR });
const hedges = [
  chain({ seed: 477, path: [{ x: 110, y: 60 }, { x: 112, y: 90 }, { x: 160, y: 92 }, { x: 200, y: 88 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.55, width: 8 }] }),
  chain({ seed: 478, path: [{ x: 110, y: 200 }, { x: 112, y: 170 }, { x: 160, y: 168 }, { x: 200, y: 172 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.55, width: 8 }] }),
]
  .flat()
  .filter((c) => !WEST_CLEAR.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));

// The town: lanes in from every gate to the market square, and houses packed between them inside the walls.
const LANES: Vec2[][] = [
  [{ x: 282, y: 130 }, { x: 316, y: 126 }, PLAZA, { x: 384, y: 134 }, { x: 408, y: 130 }],
  [{ x: 282, y: 50 }, { x: 304, y: 48 }, { x: 330, y: 46 }, { x: 348, y: 52 }],
  [{ x: 348, y: 32 }, { x: 348, y: 52 }, { x: 344, y: 84 }, { x: 350, y: 112 }],
  [{ x: 386, y: 228 }, { x: 388, y: 200 }, { x: 372, y: 164 }, { x: 356, y: 146 }],
  [{ x: 282, y: 204 }, { x: 304, y: 204 }, { x: 332, y: 198 }, { x: 346, y: 170 }, { x: 350, y: 148 }],
  [{ x: 296, y: 92 }, { x: 322, y: 100 }, { x: 344, y: 84 }, { x: 376, y: 80 }, { x: 396, y: 102 }],
];
const TOWN_CLEAR: Circle[] = [...LANES.flatMap((l) => along(l, 5)), { ...PLAZA, r: 18 }, { x: 308, y: 167, r: 26 }];
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
for (let y = 40; y < 222; y += 8) {
  for (let x = 290; x < 402; x += 8) {
    const hw = 2.5 + rng.next() * 3;
    const hh = 2.5 + rng.next() * 3;
    const cx = x + (rng.next() - 0.5) * 4;
    const cy = y + (rng.next() - 0.5) * 4;
    if (rng.next() < 0.05) continue;
    // Inside the walls, with a margin for the wall walk.
    if (cx - hw < 288 || cx + hw > 403 || cy - hh < 38 || cy + hh > 222) continue;
    const reach = Math.hypot(hw, hh);
    if (TOWN_CLEAR.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach - 1)) continue;
    if (houses.some((h) => Math.abs(h.x - cx) < h.hw + hw - 1 && Math.abs(h.y - cy) < h.hh + hh - 1)) continue;
    houses.push({ x: Math.round(cx * 2) / 2, y: Math.round(cy * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
  }
}
// Outside the walls on the east bank: a few copses, clear of the roads to the gates.
const EAST_CLEAR: Circle[] = [
  { x: 348, y: 12, r: 16 },
  { x: 438, y: 176, r: 14 },
  { x: 386, y: 248, r: 16 },
  { x: 430, y: 130, r: 18 },
  ...along([{ x: 408, y: 130 }, { x: WIDTH, y: 130 }], 8),
  ...along([{ x: 408, y: 130 }, { x: 438, y: 176 }], 6),
];
const eastCopses = clumps({ seed: 479, area: { x0: 412, y0: 4, x1: 444, y1: 256 }, spacing: 12, scale: 20, threshold: 0.55, radius: [4, 7], keepOut: EAST_CLEAR });

const TERRAIN_OBSTACLES: Json[] = [
  ...river.map((c, i) => circle(`river-${i + 1}`, c, 'water')),
  ...awayFrom(river, copses).map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
  ...eastCopses.map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
];

function millfordMap(): Json {
  const path = fileURLToPath(new URL('../../maps/campaign/millford.json', import.meta.url));
  const shipped = JSON.parse(readFileSync(path, 'utf8')) as { entities: Json[]; presentation: { scenery: Json[] } } & Json;
  const authored = shipped.entities.filter((e) => !(e.kind === 'obstacle' && TERRAIN.test(String(e.id))));
  // Each bridge is laid over the river where it stands; its banks are terrain (`river-bridge-<n>-bank-<m>`).
  const banks: Json[] = [];
  let n = 0;
  const scenery = shipped.presentation.scenery.map((s) => {
    if (s.kind !== 'bridge') return s;
    const laid = spanRiver({ id: `river-bridge-${++n}`, pos: s.pos as Vec2, width: s.width as number }, TERRAIN_OBSTACLES);
    banks.push(...laid.pieces);
    return laid.bridge;
  });
  return { ...shipped, presentation: { ...shipped.presentation, scenery }, entities: [...authored, ...TERRAIN_OBSTACLES, ...banks] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}millford.json`, millfordMap());
  console.log(`terrain: ${TERRAIN_OBSTACLES.length} (houses ${houses.length}); crossings ${JSON.stringify([NORTH_BRIDGE, ROAD_BRIDGE, FORD])}`);
}
