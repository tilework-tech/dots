/**
 * Regenerates the ground of Gullhaven — `maps/campaign/harbor.json` — keeping everything
 * authored on the map: the town wall and the Land Gate, the mole and its lighthouse, the
 * customs house, the warehouse, the market stalls, the ropewalk, the salt stores, the
 * boatyard, the tide mill, the farm, the garrison at its posts, the refugees, the gate's guard,
 * every point and region.
 * What it rewrites — the sea, the bay, the basin, the outer harbour, the creek, Gull Head,
 * the salt marsh, the copses, the hedges and the town's houses — is the ground around them,
 * so rerunning it is safe:
 *
 *   npx tsx src/tools/gen-harbor.ts
 *
 * Gullhaven is the kingdom's last port. The sea lies west, the bay north under the cliffs
 * of Gull Head; the basin and the outer harbour lie either side of the mole, which runs
 * out west from the quay. The town is packed round its streets — the shore road under the
 * cliffs, the fish lane down to the quay, the high street in from the Land Gate, the rope
 * and mill lanes up from the creek — with its market square by the customs house. East of
 * the wall: farmland, broken hedges and copses, and the salt marsh where the creek runs
 * down past the tide mill.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { along, awayFrom, boatRun, circle, rect, spanRiver, write } from './map-json';
import type { Json } from './map-json';
import { Rng } from '../core/rng';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
const HEIGHT = 260;
/** Terrain this tool writes, and the hand-laid pieces it replaced. */
const TERRAIN = /^(sea|bay|basin|outer-harbour|creek|creek-bridge-bank|gull-head|salt-marsh|copse|hedge|house|shore)(-\d+)*$/;

const MOLE: Circle[] = along([{ x: 40, y: 132 }, { x: 204, y: 132 }], 9);
const QUAY: Vec2 = { x: 220, y: 130 };

// The sea and the bay: open water off the west and north edges, their shores ragged.
const westShore = chain({ seed: 481, path: [{ x: 40, y: -6 }, { x: 46, y: 60 }, { x: 40, y: 200 }, { x: 46, y: HEIGHT + 6 }], radius: [6, 9], meander: 0.2, step: 0.7, gaps: [] }).filter(
  (c) => !MOLE.some((m) => Math.hypot(c.x - m.x, c.y - m.y) < c.r + m.r),
);
const bayShore = chain({ seed: 483, path: [{ x: 40, y: 2 }, { x: 160, y: 4 }, { x: 290, y: 1 }, { x: 384, y: 3 }], radius: [3, 6], meander: 0.06, step: 0.7, gaps: [] });
// The basin north of the mole and the outer harbour south of it: blobby water, kept off the mole, the quay and the shore.
const basin = clumps({ seed: 485, area: { x0: 48, y0: 101, x1: 198, y1: 122 }, spacing: 6, scale: 14, threshold: 0, radius: [5, 7], keepOut: [...MOLE, { ...QUAY, r: 20 }] });
const outerHarbour = clumps({ seed: 487, area: { x0: 44, y0: 142, x1: 172, y1: HEIGHT + 4 }, spacing: 7, scale: 18, threshold: 0, radius: [6, 9], keepOut: [...MOLE, { x: 185, y: 212, r: 12 }] });

// The creek, from under the town wall down to the south edge, bridged at the tide mill.
const creek = chain({
  seed: 489,
  path: [{ x: 330, y: 206 }, { x: 334, y: 222 }, { x: 330, y: 234 }, { x: 326, y: 250 }, { x: 332, y: HEIGHT + 8 }],
  radius: [5, 7],
  meander: 0.15,
  step: 0.75,
  gaps: [{ near: { x: 330, y: 234 }, width: 12 }],
});

const ROADS: Vec2[][] = [
  [{ x: WIDTH, y: 14 }, { x: 330, y: 14 }, { x: 242, y: 15 }, { x: 60, y: 16 }],
  [{ x: 242, y: 15 }, { x: 242, y: 70 }, { x: 230, y: 100 }, QUAY],
  [{ x: WIDTH, y: 130 }, { x: 330, y: 130 }, { x: 286, y: 130 }, QUAY],
  [{ x: WIDTH, y: 234 }, { x: 330, y: 234 }, { x: 250, y: 234 }, { x: 200, y: 196 }, QUAY],
  [{ x: 160, y: 80 }, { x: 210, y: 104 }, QUAY],
  [{ x: 138, y: 52 }, { x: 242, y: 46 }],
  [{ x: 286, y: 130 }, { x: 290, y: 100 }, { x: 300, y: 70 }],
  [{ x: 286, y: 130 }, { x: 292, y: 160 }],
];
const CLEAR: Circle[] = [
  ...ROADS.flatMap((r) => along(r, 6)),
  { ...QUAY, r: 22 },
  { x: 138, y: 52, r: 26 }, // the market square
  { x: 74, y: 54, r: 30 }, // the customs house and the warehouse
  { x: 269, y: 173, r: 4 },
];
/** Landmarks the houses keep off: the ropewalk, the salt stores, the boatyard, the crates. */
const LANDMARKS = [
  { x: 269, y: 173, hw: 49, hh: 3 },
  { x: 241, y: 202, hw: 19, hh: 18 },
  { x: 293, y: 202, hw: 25, hh: 18 },
  { x: 185, y: 212, hw: 5, hh: 8 },
  { x: 240, y: 108, hw: 4, hh: 4 },
  { x: 240, y: 152, hw: 4, hh: 4 },
];

const rng = new Rng(491);
const houses: { x: number; y: number; hw: number; hh: number }[] = [];
const QUARTERS = [
  { x0: 52, y0: 22, x1: 324, y1: 98 },
  { x0: 178, y0: 140, x1: 324, y1: 238 },
];
for (const q of QUARTERS) {
  for (let y = q.y0; y < q.y1; y += 9) {
    for (let x = q.x0; x < q.x1; x += 9) {
      const hw = 2.5 + rng.next() * 3;
      const hh = 2.5 + rng.next() * 2.5;
      const cx = x + (rng.next() - 0.5) * 4;
      const cy = y + (rng.next() - 0.5) * 4;
      if (rng.next() < 0.1 || cx + hw > 324 || cy - hh < q.y0 || cy + hh > q.y1) continue;
      const reach = Math.hypot(hw, hh);
      if (CLEAR.some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach - 1)) continue;
      if (LANDMARKS.some((l) => Math.abs(l.x - cx) < l.hw + hw + 2 && Math.abs(l.y - cy) < l.hh + hh + 2)) continue;
      if ([...basin, ...outerHarbour, ...bayShore].some((c) => Math.hypot(cx - c.x, cy - c.y) < c.r + reach)) continue;
      // Gull Head's cliffs rise behind the north quarter's east end.
      if (cx + hw > 282 && cy - hh < 66) continue;
      if (houses.some((h) => Math.abs(h.x - cx) < h.hw + hw - 1 && Math.abs(h.y - cy) < h.hh + hh - 1)) continue;
      houses.push({ x: Math.round(cx * 2) / 2, y: Math.round(cy * 2) / 2, hw: Math.round(hw * 2) / 2, hh: Math.round(hh * 2) / 2 });
    }
  }
}

// Gull Head: the cliffs over the bay, their seaward foot clear for the cliff path.
const LAND_CLEAR: Circle[] = [...ROADS.flatMap((r) => along(r, 7)), { x: 370, y: 85, r: 16 }, { x: 382, y: 168, r: 16 }, { x: 416, y: 70, r: 16 }];
const gullHead = clumps({ seed: 493, area: { x0: 286, y0: 24, x1: 378, y1: 64 }, spacing: 6, scale: 14, threshold: 0.12, radius: [4, 7], keepOut: LAND_CLEAR });
// The salt marsh by the creek's mouth, and the farmland's copses and broken hedges.
const saltMarsh = clumps({ seed: 495, area: { x0: 342, y0: 190, x1: 436, y1: 256 }, spacing: 7, scale: 14, threshold: 0.3, radius: [3, 5], keepOut: [...LAND_CLEAR, { x: 348, y: 251, r: 12 }] });
const copses = clumps({ seed: 497, area: { x0: 340, y0: 24, x1: 436, y1: 186 }, spacing: 13, scale: 24, threshold: 0.62, radius: [4, 7], keepOut: LAND_CLEAR });
const hedges = [
  chain({ seed: 499, path: [{ x: 346, y: 108 }, { x: 380, y: 112 }, { x: 410, y: 104 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 8 }] }),
  chain({ seed: 500, path: [{ x: 350, y: 152 }, { x: 392, y: 148 }, { x: 432, y: 154 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.6, width: 8 }] }),
  chain({ seed: 501, path: [{ x: 190, y: 244 }, { x: 250, y: 246 }, { x: 316, y: 242 }], radius: [2, 3], meander: 0.1, step: 1.6, gaps: [{ at: 0.5, width: 8 }] }),
]
  .flat()
  .filter((c) => !LAND_CLEAR.some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));

const roadsClear = (c: Circle) => !ROADS.some((r) => along(r, 7).some((k) => Math.hypot(c.x - k.x, c.y - k.y) < k.r + c.r));
const TERRAIN_OBSTACLES: Json[] = [
  rect('sea-1', 17, HEIGHT / 2, 23, HEIGHT / 2 + 10, 'water'),
  ...westShore.map((c, i) => circle(`shore-${i + 1}`, c, 'water')),
  rect('bay-1', 214, -4, 172, 5, 'water'),
  ...bayShore.filter(roadsClear).map((c, i) => circle(`bay-${i + 2}`, c, 'water')),
  ...basin.map((c, i) => circle(`basin-${i + 1}`, c, 'water')),
  ...outerHarbour.map((c, i) => circle(`outer-harbour-${i + 1}`, c, 'water')),
  ...creek.map((c, i) => circle(`creek-${i + 1}`, c, 'water')),
  ...gullHead.map((c, i) => circle(`gull-head-${i + 1}`, c, 'rock')),
  ...awayFrom(creek, saltMarsh).map((c, i) => circle(`salt-marsh-${i + 1}`, c, 'reeds')),
  ...copses.map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
  ...hedges.map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...houses.map((h, i) => rect(`house-${i + 1}`, h.x, h.y, h.hw, h.hh, 'warehouse')),
];

/**
 * The boats that bring the enemy's landings, the fishers and the relief ashore at the mole head, on the
 * mission's `boats` clock: in from beyond the west edge over the open sea to moor just
 * south of the mole head, each casting off `BOAT_MOORED` s after it comes in. They come in
 * at the mission's landing times — keep `ASHORE` in step with the mole landings in
 * `BEATS`, `FISHERS_SECONDS` and `RELIEF_SECONDS` in `src/campaign/harbor.ts`.
 * A landing comes as a flotilla, a boat for every two or so of its men, one a second, on a long
 * course that has them on the sheet from the moment the landing is called (`LANDING_WARNING`
 * ahead), so the player sees how many are coming and where they make for.
 */
const BOAT_COURSE: Vec2[] = [{ x: -16, y: 92 }, { x: 14, y: 112 }, { x: 34, y: 146 }, { x: 58, y: 147 }];
const ASHORE: readonly { at: number; boats: number; sail: number }[] = [
  { at: 26, boats: 2, sail: 17 },
  { at: 44, boats: 1, sail: 12 },
  { at: 52, boats: 3, sail: 17 },
  { at: 78, boats: 3, sail: 17 },
  { at: 90, boats: 1, sail: 12 },
];
const BOAT_MOORED = 8;
/** Moored this long before the landing comes ashore. */
const BOAT_AHEAD = 3;
const BOATS: Json[] = ASHORE.flatMap(({ at, boats, sail }) => Array.from({ length: boats }, (_, k) =>
  boatRun({ course: BOAT_COURSE, timerId: 'boats', castOff: at - BOAT_AHEAD + BOAT_MOORED + k, moored: BOAT_MOORED, sail })).flat(),
);

function harborMap(): Json {
  const path = fileURLToPath(new URL('../../maps/campaign/harbor.json', import.meta.url));
  const shipped = JSON.parse(readFileSync(path, 'utf8')) as { entities: Json[]; presentation: { scenery: Json[] } } & Json;
  const authored = shipped.entities.filter((e) => !(e.kind === 'obstacle' && TERRAIN.test(String(e.id))));
  // The tide mill's bridge is laid over the creek where it stands; its banks are terrain (`creek-bridge-bank-<n>`).
  const banks: Json[] = [];
  const scenery = [...BOATS, ...shipped.presentation.scenery.filter((s) => s.kind !== 'train').map((s) => {
    if (s.kind !== 'bridge') return s;
    const laid = spanRiver({ id: 'creek-bridge', pos: s.pos as Vec2, width: s.width as number }, TERRAIN_OBSTACLES);
    banks.push(...laid.pieces);
    return laid.bridge;
  })];
  return { ...shipped, presentation: { ...shipped.presentation, scenery }, entities: [...authored, ...TERRAIN_OBSTACLES, ...banks] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}harbor.json`, harborMap());
  console.log(`terrain: ${TERRAIN_OBSTACLES.length} (houses ${houses.length})`);
}
