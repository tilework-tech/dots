/**
 * Regenerates the ground of the Enemy Railhead — `maps/campaign/enemy-railhead.json` —
 * keeping everything authored on the map: the embankment, the goods sheds along the yard,
 * the signal box, the wagons, the canal basin and its piers, the farm buildings on the
 * approach, every guard, point and region. What it rewrites — the town's houses north of
 * the embankment (the old terrace blocks, `warehouse-*` there), the approach's woods and
 * hedges (`woods-*`, `fence-*`, `rock-*`, and its own `house-*`, `wood-*`, `hedge-*`) — is
 * the ground around them, so rerunning it is safe:
 *
 *   npx tsx src/tools/gen-enemy-railhead.ts
 *
 * The rail town that has fed the enemy's advance. From our old line in the west the
 * approach crosses fields, copses and broken hedges to the town's edge. North of the
 * embankment the town is packed along its high street, with lanes down to the underpass
 * and the level crossing and up to the barracks; south of the yard, the coal quay on the
 * canal basin.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { along, circle, rect, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const MAP_FILE = new URL('../../maps/campaign/enemy-railhead.json', import.meta.url);
/** Terrain this tool writes, and the hand-laid pieces it replaced. */
const OWN = /^(house|wood|hedge)-\d+$/;
const REPLACED = /^(woods|fence|rock)-\d+$/;
/** The old town terraces: warehouse blocks north of the embankment. */
const isOldTerrace = (e: Json): boolean => /^warehouse-\d+$/.test(String(e.id)) && (e.pos as Vec2).x > 240 && (e.pos as Vec2).y < 96;

// The town: its high street east from the town's west end, lanes down to the underpass and the level crossing, up to the barracks.
const STREETS: Vec2[][] = [
  [{ x: 230, y: 54 }, { x: 290, y: 52 }, { x: 350, y: 58 }, { x: 410, y: 54 }, { x: 460, y: 56 }],
  [{ x: 320, y: 56 }, { x: 316, y: 80 }, { x: 320, y: 100 }],
  [{ x: 410, y: 54 }, { x: 418, y: 80 }, { x: 420, y: 100 }],
  [{ x: 410, y: 54 }, { x: 436, y: 34 }, { x: 446, y: 28 }],
  [{ x: 270, y: 52 }, { x: 266, y: 24 }, { x: 290, y: 6 }],
  [{ x: 350, y: 58 }, { x: 360, y: 30 }, { x: 384, y: 10 }],
  [{ x: 262, y: 54 }, { x: 258, y: 80 }, { x: 252, y: 94 }],
];
const TOWN_CLEAR: Circle[] = [...STREETS.flatMap((s) => along(s, 6)), { x: 446, y: 28, r: 14 }, { x: 330, y: 56, r: 12 }];
const rng = new Rng(521);
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
for (let y = 6; y < 94; y += 9) {
  for (let x = 246; x < 458; x += 9) {
    const hw = 2.5 + rng.next() * 3;
    const hh = 2.5 + rng.next() * 2.5;
    const cx = x + (rng.next() - 0.5) * 4;
    const cy = y + (rng.next() - 0.5) * 4;
    // Off the embankment's foot and the map's edges.
    if (rng.next() < 0.08 || cy + hh > 92 || cy - hh < 1 || cx + hw > 459) continue;
    const reach = Math.hypot(hw, hh);
    if (TOWN_CLEAR.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach - 1)) continue;
    if (houses.some((h) => Math.abs(h.x - cx) < h.hw + hw - 1 && Math.abs(h.y - cy) < h.hh + hh - 1)) continue;
    houses.push({ x: Math.round(cx * 2) / 2, y: Math.round(cy * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
  }
}

// The approach: copses and broken hedges between our line and the town, clear of the three ways in.
const APPROACH_CLEAR: Circle[] = [
  ...along([{ x: 40, y: 130 }, { x: 140, y: 100 }, { x: 236, y: 54 }], 8),
  ...along([{ x: 40, y: 130 }, { x: 251, y: 130 }], 9),
  ...along([{ x: 40, y: 130 }, { x: 140, y: 160 }, { x: 236, y: 175 }], 8),
  { x: 50, y: 130, r: 28 },
  // The farm buildings on the approach.
  { x: 100, y: 46, r: 14 },
  { x: 125, y: 40, r: 14 },
  { x: 90, y: 207, r: 14 },
  { x: 112, y: 210, r: 12 },
  { x: 195, y: 78, r: 26 },
  { x: 195, y: 183, r: 20 },
  { x: 140, y: 150, r: 10 },
];
const woods = clumps({ seed: 523, area: { x0: 4, y0: 4, x1: 226, y1: 256 }, spacing: 13, scale: 28, threshold: 0.55, radius: [4, 9], keepOut: APPROACH_CLEAR });
const hedges = [
  chain({ seed: 525, path: [{ x: 20, y: 88 }, { x: 70, y: 90 }, { x: 112, y: 86 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 8 }] }),
  chain({ seed: 526, path: [{ x: 20, y: 172 }, { x: 70, y: 170 }, { x: 112, y: 174 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.4, width: 8 }] }),
  chain({ seed: 527, path: [{ x: 150, y: 60 }, { x: 152, y: 90 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 7 }] }),
  chain({ seed: 528, path: [{ x: 150, y: 170 }, { x: 152, y: 200 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 7 }] }),
]
  .flat()
  .filter((c) => !APPROACH_CLEAR.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));

const TERRAIN_OBSTACLES: Json[] = [
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
  ...woods.map((c, i) => circle(`wood-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
];

function railheadMap(): Json {
  const shipped = JSON.parse(readFileSync(fileURLToPath(MAP_FILE), 'utf8')) as { entities: Json[] } & Json;
  const authored = shipped.entities.filter((e) => !(e.kind === 'obstacle' && (OWN.test(String(e.id)) || REPLACED.test(String(e.id)) || isOldTerrace(e))));
  return { ...shipped, entities: [...authored, ...TERRAIN_OBSTACLES] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  write(fileURLToPath(MAP_FILE), railheadMap());
  console.log(`terrain: ${TERRAIN_OBSTACLES.length} (houses ${houses.length})`);
}
