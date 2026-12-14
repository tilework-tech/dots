/**
 * Generates the Varnholt Hillfort ground — `maps/campaign/hillfort.json` — from the
 * organic terrain toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-hillfort.ts
 *
 * The enemy's hillfort crowns a hill east of the valley: an outer ring of earthwork shut
 * by three barred gates — the west and south gates facing the valley (`west-gate-bar`,
 * `south-gate-bar`), each with a picket dug in before it, and the north gate where the
 * enemy's camp road comes in (`north-gate-bar`) — and an inner ring round the keep, its
 * gate (`inner-gate`) and the narrow postern on the far side (`postern-gate`) both barred
 * until the ram breaks the gate. Inside the outer ring on the west, the outer works face
 * the valley. West of the hill: the beacon knoll (a lookout into the fort), copses, hedged
 * fields and the army's line.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, rect, regionRect, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
const HEIGHT = 260;
const KEEP: Vec2 = { x: 300, y: 130 };
const OUTER_R = 76;
const INNER_R = 34;
const OUTER_WORKS: Vec2 = { x: KEEP.x - 54, y: KEEP.y };
const BEACON: Vec2 = { x: 176, y: 70 };
const LINE: Vec2 = { x: 50, y: 130 };
/** The outer gates, by their bearing from the keep (degrees, 0 = east). */
const WEST_DEG = 180;
const SOUTH_DEG = 150;
const NORTH_DEG = -90;
const bearing = (deg: number, r: number): Vec2 => ({
  x: Math.round(KEEP.x + Math.cos((deg * Math.PI) / 180) * r),
  y: Math.round(KEEP.y + Math.sin((deg * Math.PI) / 180) * r),
});
const WEST_GATE = bearing(WEST_DEG, OUTER_R);
const SOUTH_GATE = bearing(SOUTH_DEG, OUTER_R);
const NORTH_GATE = bearing(NORTH_DEG, OUTER_R);
const WEST_FOOT = bearing(WEST_DEG, OUTER_R + 12);
const SOUTH_FOOT = bearing(SOUTH_DEG, OUTER_R + 12);
/** Where the camp's bands come round the hill to go after the rams. */
const NORTH_SLOPE: Vec2 = { x: 236, y: 30 };

/** A barred gate across the ring's gap at `deg`: a stone bar 6 deep, `half` either side of the road. */
function gateBar(id: string, deg: number, half: number): Json {
  const at = bearing(deg, OUTER_R);
  const axis = { x: Math.cos((deg * Math.PI) / 180), y: Math.sin((deg * Math.PI) / 180) };
  const bar = rect(id, at.x, at.y, 3, half, 'stone-wall');
  return { ...bar, footprint: { ...(bar.footprint as Json), axis }, opens: true };
}

/** A ring of earthwork round the keep: a closed chain of circles, with gaps at the given angles (degrees, 0 = east). */
function ring(seed: number, radius: number, gaps: { deg: number; width: number }[]): Circle[] {
  const path: Vec2[] = [];
  const start = -45; // the ring's seam (start = end) lies north-east, away from every gap
  for (let i = 0; i <= 24; i++) {
    const a = ((start + (i / 24) * 360) * Math.PI) / 180;
    path.push({ x: KEEP.x + Math.cos(a) * radius, y: KEEP.y + Math.sin(a) * radius });
  }
  const total = 360;
  return chain({
    seed,
    path,
    radius: [4, 7],
    meander: 0.04,
    step: 0.7,
    gaps: gaps.map((g) => ({ at: ((((g.deg - start) % 360) + 360) % 360) / total, width: g.width })),
  });
}

const outer = ring(151, OUTER_R, [
  { deg: SOUTH_DEG, width: 12 }, // the south gate
  { deg: NORTH_DEG, width: 12 }, // the north gate, the enemy's camp road
  { deg: WEST_DEG, width: 14 }, // the west gate onto the outer works
]);
const innerRaw = ring(153, INNER_R, [
  { deg: 180, width: 12 }, // the inner gate, barred until the ram breaks it
  { deg: 20, width: 6 }, // the postern, on the far side
]);

const ROAD: Vec2[] = [{ x: 0, y: 130 }, LINE, { x: 120, y: 132 }, { x: 180, y: 130 }, { x: KEEP.x - OUTER_R, y: 130 }, OUTER_WORKS, KEEP];
const CAMP_ROAD: Vec2[] = [{ x: 400, y: 0 }, { x: 360, y: 24 }, { x: KEEP.x, y: KEEP.y - OUTER_R }, { x: KEEP.x, y: KEEP.y - INNER_R - 10 }];
const CLEAR: Circle[] = [
  ...along(ROAD, 8),
  ...along(CAMP_ROAD, 7),
  ...along([{ x: 180, y: 200 }, SOUTH_FOOT, SOUTH_GATE], 6),
  ...along([{ x: 360, y: 24 }, NORTH_SLOPE, { x: 200, y: 90 }], 6),
  { ...LINE, r: 30 },
  { ...BEACON, r: 14 },
  { x: KEEP.x, y: KEEP.y, r: OUTER_R + 12 },
  { x: 420, y: 30, r: 20 },
];

const copses = clumps({
  seed: 161,
  area: { x0: 90, y0: 6, x1: 220, y1: 254 },
  spacing: 12,
  scale: 30,
  threshold: 0.55,
  radius: [4, 8],
  keepOut: CLEAR,
});
const eastWoods = clumps({
  seed: 163,
  area: { x0: 380, y0: 60, x1: 436, y1: 256 },
  spacing: 12,
  scale: 28,
  threshold: 0.5,
  radius: [4, 8],
  keepOut: CLEAR,
});
const knoll = clumps({
  seed: 165,
  area: { x0: BEACON.x - 16, y0: BEACON.y - 16, x1: BEACON.x + 16, y1: BEACON.y + 14 },
  spacing: 5,
  scale: 8,
  threshold: 0.45,
  radius: [2, 4],
  keepOut: [{ ...BEACON, r: 7 }, ...along([BEACON, { x: BEACON.x - 4, y: BEACON.y + 20 }], 4)],
});
const hedges = [
  chain({ seed: 171, path: [{ x: 30, y: 80 }, { x: 80, y: 74 }, { x: 120, y: 84 }], radius: [2, 3], meander: 0.08, step: 2.2, gaps: [{ at: 0.5, width: 6 }] }),
  chain({ seed: 172, path: [{ x: 30, y: 184 }, { x: 80, y: 190 }, { x: 120, y: 178 }], radius: [2, 3], meander: 0.08, step: 2.2, gaps: [{ at: 0.4, width: 6 }] }),
];

const INNER_GATE: Vec2 = { x: KEEP.x - INNER_R, y: KEEP.y };
const POSTERN: Vec2 = { x: KEEP.x + Math.cos(Math.PI / 9) * INNER_R, y: KEEP.y + Math.sin(Math.PI / 9) * INNER_R };
const hardGround = [...outer, ...innerRaw, ...knoll, ...hedges.flat()];

export const OBSTACLES: Json[] = [
  ...outer.map((c, i) => circle(`outer-bank-${i + 1}`, c, 'rock')),
  ...innerRaw.map((c, i) => circle(`inner-bank-${i + 1}`, c, 'rock')),
  ...knoll.map((c, i) => circle(`knoll-${i + 1}`, c, 'rock')),
  ...hedges.flat().map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, copses).map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, eastWoods).map((c, i) => circle(`east-wood-${i + 1}`, c, 'woods')),
  // The outer gates: the west and south broken by the rams, the north opened when the camp sallies.
  gateBar('west-gate-bar', WEST_DEG, 10),
  gateBar('south-gate-bar', SOUTH_DEG, 9),
  gateBar('north-gate-bar', NORTH_DEG, 9),
  // The inner gate and the postern: barred until the ram breaks the gate.
  { ...rect('inner-gate', INNER_GATE.x, INNER_GATE.y, 3, 9, 'stone-wall'), opens: true },
  { ...rect('postern-gate', POSTERN.x, POSTERN.y, 3, 7, 'stone-wall'), opens: true },
  rect('keep-hall', KEEP.x + 8, KEEP.y - 10, 7, 5, 'stone-wall'),
  rect('barracks', KEEP.x + 10, KEEP.y + 12, 6, 4, 'warehouse'),
  rect('camp-tents', 404, 34, 8, 5, 'warehouse'),
  rect('farm', 70, 50, 8, 6, 'warehouse'),
];

const SCENERY: Json[] = [
  // Decoration only: the beacon keeper's hut, beside the lookout.
  { kind: 'cottage', pos: { x: BEACON.x - 16, y: BEACON.y + 6 }, width: 14, height: 10 },
  label('Varnholt', KEEP.x, KEEP.y + 22),
  label('Outer works', OUTER_WORKS.x, OUTER_WORKS.y - 18),
  label('West gate', WEST_GATE.x - 4, WEST_GATE.y - 18),
  label('South gate', SOUTH_GATE.x - 14, SOUTH_GATE.y + 18),
  label('North gate', KEEP.x + 18, KEEP.y - OUTER_R - 6),
  label('Postern', KEEP.x + INNER_R + 10, KEEP.y + 18),
  label('Beacon knoll', BEACON.x, BEACON.y - 20),
  label('Their camp', 404, 50),
  label('Our line', LINE.x, LINE.y + 26),
];

function units(side: string, name: string, at: readonly Vec2[], extra: Json = {}): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...extra }));
}
const block = (c: Vec2, cols: number, rows: number, gap = 4): Vec2[] => {
  const out: Vec2[] = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) out.push({ x: c.x - ((cols - 1) * gap) / 2 + k * gap, y: c.y - ((rows - 1) * gap) / 2 + r * gap });
  return out;
};
const ringOf = (c: Vec2, n: number, r: number): Vec2[] =>
  Array.from({ length: n }, (_, i) => ({ x: Math.round(c.x + Math.cos((i / n) * Math.PI * 2) * r), y: Math.round(c.y + Math.sin((i / n) * Math.PI * 2) * r) }));

function hillfortMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'hillfort',
      name: 'Varnholt Hillfort',
      description:
        "The enemy's hillfort above the valley: an outer ring of earthwork shut by barred gates on the west, south and north, pickets dug in before the west and south gates, the outer works inside facing the valley, and an inner ring round the keep with a barred gate and a barred postern on the far side. The beacon knoll west of the hill looks into the fort.",
      scenery: SCENERY,
    },
    entities: [
      // West → east: our line, the outer works, the keep, their camp (B's muster).
      { kind: 'capturePoint', id: 'outer-works', pos: OUTER_WORKS, radius: 12, owner: 'B', requires: { A: ['outer-works'], B: ['outer-works'] } },
      { kind: 'capturePoint', id: 'keep', pos: KEEP, radius: 12, owner: 'B', capturableBy: [], requires: { A: ['keep'], B: ['keep'] } },
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: LINE.x - 20, y: LINE.y }, radius: 10, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 420, y: 60 }, radius: 10, side: 'B' },
      regionRect('camp-road', 400, 8, 24, 14),
      regionRect('north-gate', NORTH_GATE.x, NORTH_GATE.y, 20, 18),
      regionRect('north-slope', NORTH_SLOPE.x, NORTH_SLOPE.y, 16, 12),
      // Our reserve comes in by the road from the west edge.
      { ...regionRect('reserve-road', 76, LINE.y, 10, 20), owner: 'A', marked: false },
      regionRect('works-yard', OUTER_WORKS.x, OUTER_WORKS.y, 20, 20),
      regionRect('keep-yard', KEEP.x, KEEP.y, 16, 16),
      // The rams' way up: from their park behind the line to the outer gates' feet, then the inner gate's foot.
      regionRect('ram-park', LINE.x + 16, LINE.y, 10, 10),
      regionRect('west-gate-foot', WEST_FOOT.x, WEST_FOOT.y, 10, 14),
      regionRect('south-gate-foot', SOUTH_FOOT.x, SOUTH_FOOT.y, 12, 12),
      regionRect('inner-gate-foot', KEEP.x - INNER_R - 10, KEEP.y, 10, 14),
      { kind: 'region', id: 'beacon', shape: 'circle', pos: BEACON, radius: 6, vantage: 150 },
      ...units('A', 'line-company', block({ x: LINE.x + 10, y: LINE.y }, 6, 6)),
      ...units('B', 'west-picket', block({ x: WEST_FOOT.x - 6, y: WEST_FOOT.y }, 2, 3), { guard: 12 }),
      ...units('B', 'south-picket', block({ x: SOUTH_FOOT.x - 4, y: SOUTH_FOOT.y + 4 }, 3, 2), { guard: 12 }),
      ...units('B', 'works-guard', ringOf(OUTER_WORKS, 12, 8), { guard: 17 }),
      ...units('B', 'gate-guard', block({ x: KEEP.x, y: KEEP.y - OUTER_R + 10 }, 2, 2), { guard: 10 }),
      ...units('B', 'keep-guard', [...ringOf(KEEP, 8, 5), ...ringOf(KEEP, 6, 9)], { guard: 16 }),
      ...units('B', 'postern-guard', block({ x: KEEP.x + INNER_R + 6, y: KEEP.y + 12 }, 2, 1), { guard: 8 }),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}hillfort.json`, hillfortMap());
  console.log(`obstacles: ${OBSTACLES.length}`);
}
