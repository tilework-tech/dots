/**
 * Generates the Outpost ground — `maps/campaign/outpost.json` and, on the same
 * obstacles, `maps/campaign/outpost-retake.json` — from the organic terrain
 * toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-outpost.ts
 *
 * The Wend rises at a reed spring north-east of the outpost and winds south to
 * the map edge; the road crosses it at the Wend bridge and the drovers' way wades
 * it at the wide shallows far south. North of the spring there is no river, only
 * the Wendwood — stands of trees with open rides of every width between them. West
 * of the outpost: the hamlet, hedged fields, Harrow copse and the Scar, a broken
 * rock ridge whose saddles the way home threads.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, openings, rect, regionRect, spanRiver, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 400;
const HEIGHT = 240;
const OUTPOST: Vec2 = { x: 200, y: 120 };
const SPRING: Vec2 = { x: 272, y: 84 };
const BRIDGE_ROAD: Vec2 = { x: 282, y: 124 };
const SHALLOWS_NEAR: Vec2 = { x: 292, y: 206 };

/** Ground that must stay open: the road, the outpost, the hamlet lanes, the posts. */
const ROAD: Vec2[] = [
  { x: 0, y: 120 }, { x: 40, y: 118 }, { x: 80, y: 122 }, { x: 120, y: 118 }, { x: 160, y: 120 },
  { x: 200, y: 120 }, { x: 240, y: 122 }, { x: 282, y: 124 }, { x: 320, y: 128 }, { x: 360, y: 124 },
  { x: 400, y: 126 },
];
const DROVE: Vec2[] = [
  { x: 400, y: 214 }, { x: 350, y: 210 }, { x: 292, y: 206 }, { x: 250, y: 196 }, { x: 222, y: 170 },
  { x: 208, y: 140 },
];
const CLEAR: Circle[] = [
  ...along(ROAD, 7),
  ...along(DROVE, 6),
  { ...OUTPOST, r: 34 },
  { x: 92, y: 120, r: 30 }, // the hamlet
  { x: 238, y: 66, r: 12 }, // the watch knoll's top
  { ...SPRING, r: 12 },
  { x: SPRING.x - 16, y: SPRING.y - 1, r: 7 }, // the spring picket
  { x: 10, y: 120, r: 16 },
  { x: 318, y: 8, r: 18 }, // where the enemy comes on through the wood
  { x: 330, y: 232, r: 14 }, // where the enemy comes on at the shallows
];

// The Wend: a reed spring, then water winding south; the bridge and the shallows.
const wend = chain({
  seed: 41,
  path: [SPRING, { x: 292, y: 110 }, { x: 278, y: 148 }, { x: 298, y: 184 }, { x: 284, y: 214 }, { x: 302, y: HEIGHT + 12 }],
  radius: [6, 12],
  meander: 0.28,
  step: 0.8,
  gaps: [
    { near: BRIDGE_ROAD, width: 10 },
    { near: SHALLOWS_NEAR, width: 18 },
  ],
});
const spring = clumps({
  seed: 7,
  area: { x0: SPRING.x - 14, y0: SPRING.y - 16, x1: SPRING.x + 14, y1: SPRING.y + 4 },
  spacing: 5,
  scale: 14,
  threshold: 0.42,
  radius: [2, 3.5],
  keepOut: [{ x: SPRING.x - 12, y: SPRING.y - 2, r: 5 }],
});

// The Wendwood, north of the spring and across the river's head.
const wendwood = clumps({
  seed: 12,
  area: { x0: 212, y0: 4, x1: 392, y1: 96 },
  spacing: 11,
  scale: 42,
  threshold: 0.5,
  radius: [4, 10],
  keepOut: CLEAR,
});
// Copses and orchards on the east bank; Harrow copse and field trees in the west.
const eastCopses = clumps({
  seed: 5,
  area: { x0: 300, y0: 140, x1: 392, y1: 236 },
  spacing: 12,
  scale: 30,
  threshold: 0.56,
  radius: [4, 8],
  keepOut: [...CLEAR, ...wend.map((c) => ({ ...c, r: c.r + 4 }))],
});
const westWoods = clumps({
  seed: 23,
  area: { x0: 26, y0: 6, x1: 176, y1: 234 },
  spacing: 12,
  scale: 34,
  threshold: 0.6,
  radius: [4, 9],
  keepOut: CLEAR,
});

// The Scar: a broken rock ridge south-west of the outpost, two saddles.
const scar = chain({
  seed: 9,
  path: [{ x: 112, y: 168 }, { x: 160, y: 190 }, { x: 196, y: HEIGHT + 6 }],
  radius: [4, 7],
  meander: 0.22,
  step: 0.9,
  gaps: [
    { at: 0.3, width: 7 },
    { at: 0.68, width: 13 },
  ],
});
// The watch knoll: a scatter of rock round an open top.
const KNOLL: Vec2 = { x: 238, y: 64 };
const knoll = clumps({
  seed: 3,
  area: { x0: KNOLL.x - 20, y0: KNOLL.y - 20, x1: KNOLL.x + 20, y1: KNOLL.y + 16 },
  spacing: 6,
  scale: 9,
  threshold: 0.4,
  radius: [2.5, 5],
  keepOut: [...CLEAR, { x: KNOLL.x - 12, y: KNOLL.y + 14, r: 5 }],
});
// Hedgerows round the hamlet's fields, field gates left open.
const hedges = [
  chain({ seed: 31, path: [{ x: 40, y: 64 }, { x: 70, y: 58 }, { x: 132, y: 66 }], radius: [2, 3], meander: 0.08, step: 2.2, gaps: [{ at: 0.55, width: 6 }] }),
  chain({ seed: 32, path: [{ x: 44, y: 176 }, { x: 88, y: 170 }, { x: 128, y: 180 }], radius: [2, 3], meander: 0.08, step: 2.2, gaps: [{ at: 0.4, width: 6 }] }),
  chain({ seed: 33, path: [{ x: 140, y: 150 }, { x: 146, y: 196 }], radius: [2, 3], meander: 0.1, step: 2.2, gaps: [{ at: 0.5, width: 5 }] }),
];

const [BRIDGE, SHALLOWS] = openings(wend, 2) as [Vec2, Vec2];

const hardGround = [...wend, ...scar, ...knoll, ...hedges.flat()];

const WEND = wend.map((c, i) => circle(`wend-${i + 1}`, c, 'water'));
const WEND_SPAN = spanRiver({ id: 'wend-bridge', pos: BRIDGE, width: 22 }, WEND);

export const OBSTACLES: Json[] = [
  ...WEND,
  ...WEND_SPAN.pieces,
  ...spring.map((c, i) => circle(`spring-reeds-${i + 1}`, c, 'reeds')),
  ...scar.map((c, i) => circle(`scar-${i + 1}`, c, 'rock')),
  ...knoll.map((c, i) => circle(`knoll-${i + 1}`, c, 'rock')),
  ...hedges.flat().map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, wendwood).map((c, i) => circle(`wendwood-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, eastCopses).map((c, i) => circle(`copse-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, westWoods).map((c, i) => circle(`harrow-${i + 1}`, c, 'woods')),
  // The outpost palisade: closed north, south and east but for the road gate; open west.
  rect('palisade-north', 208, 100, 14, 1, 'fence'),
  rect('palisade-south', 208, 140, 14, 1, 'fence'),
  rect('palisade-east-north', 222, 106, 1, 7, 'fence'),
  rect('palisade-east-south', 222, 134, 1, 7, 'fence'),
  rect('storehouse', 160, 84, 9, 6, 'warehouse'),
  // The hamlet.
  rect('cottage-north', 86, 102, 7, 5, 'warehouse'),
  rect('cottage-south', 100, 140, 6, 5, 'warehouse'),
  rect('barn', 70, 138, 9, 6, 'warehouse'),
  rect('smithy', 114, 100, 5, 4, 'warehouse'),
  rect('woodpile', 124, 138, 3, 2, 'cargo-stack'),
];

const SCENERY: Json[] = [
  { kind: 'cottage', pos: { x: KNOLL.x - 16, y: KNOLL.y + 2 }, width: 14, height: 10 },
  label('Outpost', 200, 94),
  label('Wend bridge', BRIDGE.x + 4, BRIDGE.y - 14),
  label('The shallows', SHALLOWS.x + 6, SHALLOWS.y + 18),
  label('Wend spring', SPRING.x + 14, SPRING.y + 6),
  label('Wendwood', 320, 40),
  label('Watch knoll', KNOLL.x, KNOLL.y - 26),
  label('Hamlet', 92, 90),
  label('The Scar', 150, 206),
  label('Harrow copse', 60, 30),
  WEND_SPAN.bridge,
];

/**
 * The watch knoll as a lookout: whoever stands on its top sees the Wendwood's rides, the spring and the
 * bridge, but not the shallows far south — those need a watch of their own.
 */
const watchKnoll: Json = { kind: 'region', id: 'watch-knoll', shape: 'circle', pos: KNOLL, radius: 8, vantage: 110 };

function outpostMap(): Json {
  const garrison: Json[] = [];
  const post = (name: string, at: readonly Vec2[], offset = 0) =>
    at.forEach((p, i) => garrison.push({ kind: 'unit', id: `${name}-${i + offset + 1}`, pos: p, side: 'A', role: 'combatant', hp: 26 }));
  post('bridge-picket', [-6, 6, -3].map((dy, i) => ({ x: BRIDGE.x - 18 - (i >> 1) * 6, y: BRIDGE.y + dy })));
  post('shallows-watch', [{ x: SHALLOWS.x - 22, y: SHALLOWS.y - 8 }, { x: SHALLOWS.x - 26, y: SHALLOWS.y - 2 }]);
  post('spring-picket', [{ x: SPRING.x - 16, y: SPRING.y - 4 }]);
  post('knoll-watch', [{ x: KNOLL.x - 2, y: KNOLL.y - 2 }, { x: KNOLL.x + 3, y: KNOLL.y + 1 }]);
  for (let group = 0; group < 2; group++) {
    post('outpost-company', Array.from({length: 6}, (_, i) => ({
      x: 194 + (i % 3) * 4, y: (group === 0 ? 104 : 128) + Math.floor(i / 3) * 4,
    })), group * 12);
  }
  post('road-reserve', Array.from({ length: 8 }, (_, i) => ({ x: 132 + (i % 4) * 4, y: 116 + Math.floor(i / 4) * 4 })));
  post('hamlet-militia', Array.from({ length: 12 }, (_, i) => ({ x: 84 + (i % 4) * 3.2, y: 116 + Math.floor(i / 4) * 3.2 })));
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'outpost',
      name: 'Outpost',
      description:
        'A palisaded outpost on the border road. East of it the Wend winds south from its spring, crossed by the road at the Wend bridge and waded at the shallows far south; north of the spring there is no river, only the Wendwood. West lie the hamlet, its hedged fields, Harrow copse and the broken ridge called the Scar.',
      scenery: SCENERY,
    },
    entities: [
      { kind: 'capturePoint', id: 'outpost', pos: OUTPOST, radius: 24, owner: 'A', requires: { A: ['outpost'], B: ['outpost'] } },
      { kind: 'capturePoint', id: 'hamlet', pos: { x: 92, y: 120 }, radius: 24, owner: 'A', requires: { A: ['hamlet'], B: ['hamlet'] } },
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 92, y: 120 }, radius: 10, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 384, y: 126 }, radius: 10, side: 'B' },
      wayOut(regionRect('exit', 10, 120, 20, 240)),
      regionRect('north-road', 318, 8, 36, 14),
      regionRect('east-road', 390, 126, 16, 36),
      regionRect('south-road', 330, 232, 30, 12),
      regionRect('wood-edge', 238, 30, 24, 50),
      regionRect('bridge', BRIDGE.x, BRIDGE.y, 24, 12),
      regionRect('shallows', SHALLOWS.x, SHALLOWS.y, 24, 22),
      regionRect('bridge-muster', 326, 126, 16, 16),
      regionRect('wood-muster', 282, 28, 16, 16),
      regionRect('shallows-muster', 330, 214, 16, 16),
      regionRect('road-cutters', 140, 18, 18, 18),
      regionRect('hamlet-muster', 92, 120, 16, 16),
      regionRect('hamlet-yard', 92, 120, 30, 30),
      regionRect('hamlet-shell', 92, 112, 42, 22),
      regionRect('hamlet-raid', 94, 40, 16, 12),
      regionRect('raid-lane', 160, 6, 20, 12),
      regionRect('reserve-ready', 138, 120, 22, 22),
      regionRect('hamlet-ready', 138, 120, 18, 18),
      regionRect('shallows-watch-zone', 270, 200, 38, 32),
      regionRect('bridge-watch', 264, 124, 38, 32),
      regionRect('wood-watch', 246, 66, 38, 38),
      regionRect('palisade-north-sector', 200, 108, 40, 28),
      regionRect('palisade-gate-sector', 218, 120, 36, 36),
      regionRect('palisade-south-sector', 200, 132, 40, 28),
      regionRect('outpost-yard', 204, 120, 16, 16),
      // Each post's ring (its capture radius) and the whole field: an assault goes to whichever post holds fewer of
      // ours, and the road is cut with a loss only while more than four of ours are still on the field.
      regionRect('outpost-ring', 200, 120, 48, 48),
      regionRect('hamlet-ring', 92, 120, 48, 48),
      regionRect('field', 200, 120, 400, 240),
      watchKnoll,
      ...garrison,
      ...OBSTACLES,
    ],
  };
}

function retakeMap(): Json {
  const guards: Json[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    guards.push({
      kind: 'unit',
      id: `outpost-guard-${i + 1}`,
      pos: { x: Math.round(OUTPOST.x + Math.cos(a) * 7), y: Math.round(OUTPOST.y + Math.sin(a) * 7) },
      side: 'B',
      role: 'combatant',
      guard: 19,
    });
  }
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'outpost-retake',
      name: 'Outpost — retaken',
      description:
        'The outpost again, now held by the enemy with the Wend at their backs: the Wend bridge on the road, the shallows far south, the Wendwood north of the spring. Our line runs west of the hamlet.',
      scenery: SCENERY,
    },
    entities: [
      { kind: 'capturePoint', id: 'outpost', pos: OUTPOST, radius: 14, owner: 'B' },
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 18, y: 120 }, radius: 12, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 380, y: 126 }, radius: 12, side: 'B' },
      regionRect('north-road', 318, 8, 36, 14),
      regionRect('east-road', 390, 126, 16, 36),
      regionRect('south-road', 330, 232, 30, 12),
      regionRect('wood-edge', 238, 30, 24, 50),
      regionRect('bridge', BRIDGE.x, BRIDGE.y, 24, 12),
      regionRect('shallows', SHALLOWS.x, SHALLOWS.y, 24, 22),
      { kind: 'region', id: 'west-gate', shape: 'circle', pos: { x: 182, y: 120 }, radius: 6 },
      regionRect('outpost-yard', 204, 120, 16, 16),
      // The outpost's own ring: the hold counts only while men of ours stand in it.
      { kind: 'region', id: 'outpost-ring', shape: 'circle', pos: OUTPOST, radius: 14 },
      // Where the line comes up from the west once the hold is done, and the enemy's camp it drives on to.
      { ...regionRect('relief-road', 66, 120, 14, 40), owner: 'A', marked: false },
      regionRect('camp-yard', 350, 126, 14, 14),
      watchKnoll,
      ...guards,
      // The camp's guard, dug in round it.
      ...[0, 1, 2, 3, 4, 5].map((i) => ({ kind: 'unit', id: `camp-guard-${i + 1}`, pos: { x: 346 + (i % 3) * 4, y: 124 + Math.floor(i / 3) * 4 }, side: 'B', role: 'combatant', guard: 10 })),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  if (!process.argv.includes('--retake-only')) write(`${root}outpost.json`, outpostMap());
  if (!process.argv.includes('--defend-only')) write(`${root}outpost-retake.json`, retakeMap());
  console.log(`obstacles: ${OBSTACLES.length}`);
}
