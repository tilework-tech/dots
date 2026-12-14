/**
 * Generates the Ridge ground — `maps/campaign/ridge.json` and, on the same
 * obstacles, `maps/campaign/ridge-assault.json` — from the organic terrain
 * toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-ridge.ts
 *
 * An escarpment winds north to south across the map, its steep face to the east.
 * It breaks in three places, each different: a narrow col in the north, the road
 * cut where the road west climbs over, and the broad south shoulder. Rock spurs
 * run east off the crest, so each approach climbs its own
 * gully through scree, and the Hartwood covers the north slope. Behind the crest:
 * the ridge top and the dressing station beside the road, the crag above the road
 * cut that looks down every gully, then woods, farms and the hedged road west.
 *
 * The assault map is the same ground with the enemy's works on it: an earthwork round
 * the ridge top from the crag to the crest south of the road cut, broken at three
 * gates, an outpost out in front of each, and a reserve behind the road cut.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, openings, rect, regionRect, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 400;
const HEIGHT = 240;
const RIDGE: Vec2 = { x: 200, y: 120 };
const STATION: Vec2 = { x: 192, y: 120 };
const CRAG: Vec2 = { x: 208, y: 82 };

// The escarpment: watertight rock but at its three breaks.
const crest = chain({
  seed: 17,
  path: [
    { x: 232, y: -12 }, { x: 224, y: 32 }, { x: 234, y: 74 }, { x: 226, y: 120 }, { x: 236, y: 164 },
    { x: 226, y: 204 }, { x: 234, y: HEIGHT + 12 },
  ],
  radius: [5, 9],
  meander: 0.16,
  step: 0.7,
  gaps: [
    { near: { x: 228, y: 46 }, width: 7 },
    { near: { x: 226, y: 120 }, width: 12 },
    { near: { x: 230, y: 194 }, width: 22 },
  ],
});
const [NORTH, CUT, SOUTH] = openings(crest, 3) as [Vec2, Vec2, Vec2];

const NORTH_PICKET: Vec2 = { x: NORTH.x - 34, y: NORTH.y };
const SOUTH_TRACK: Vec2 = { x: SOUTH.x - 64, y: SOUTH.y + 10 };
const SOUTH_GULLY: Vec2 = { x: SOUTH.x + 26, y: SOUTH.y + 18 };
const ROAD_WEST: Vec2 = { x: 120, y: 120 };

/** The road from the enemy's ground over the road cut and down to the western edge. */
const ROAD: Vec2[] = [
  { x: WIDTH, y: 110 }, { x: 344, y: 110 }, { x: 300, y: 112 }, { x: 262, y: 118 }, CUT, STATION,
  { x: 150, y: 120 }, ROAD_WEST, { x: 60, y: 118 }, { x: 0, y: 120 },
];
const NORTH_TRACK: Vec2[] = [{ x: 384, y: 30 }, { x: 330, y: 38 }, { x: 276, y: 44 }, NORTH, NORTH_PICKET, STATION];
const SOUTH_WAY: Vec2[] = [{ x: 384, y: 214 }, { x: 330, y: 206 }, { x: 272, y: 198 }, SOUTH, SOUTH_TRACK, ROAD_WEST];
const CLEAR: Circle[] = [
  ...along(ROAD, 7),
  ...along(NORTH_TRACK, 6),
  ...along(SOUTH_WAY, 7),
  ...along([SOUTH_GULLY, SOUTH], 6),
  { ...RIDGE, r: 26 },
  { ...CRAG, r: 7 },
  { x: 12, y: 120, r: 16 },
  { x: 366, y: 110, r: 16 },
];

// Spurs off the crest's steep face: the gullies between them lead up to the breaks.
const spurs = [
  chain({ seed: 51, path: [{ x: 236, y: 14 }, { x: 262, y: 8 }, { x: 290, y: 18 }], radius: [3, 6], meander: 0.2, step: 0.8 }),
  chain({ seed: 52, path: [{ x: 240, y: 84 }, { x: 268, y: 78 }, { x: 296, y: 90 }], radius: [3, 7], meander: 0.2, step: 0.8 }),
  chain({ seed: 53, path: [{ x: 242, y: 156 }, { x: 272, y: 150 }, { x: 300, y: 162 }], radius: [3, 6], meander: 0.2, step: 0.8 }),
];
const scree = clumps({
  seed: 61,
  area: { x0: 244, y0: 24, x1: 336, y1: 232 },
  spacing: 7,
  scale: 22,
  threshold: 0.58,
  radius: [1.5, 3.5],
  keepOut: CLEAR,
});
// The crag: rocks along the east lip of a flat top above the road cut.
const crag = clumps({
  seed: 63,
  area: { x0: CRAG.x - 16, y0: CRAG.y - 16, x1: CRAG.x + 16, y1: CRAG.y + 12 },
  spacing: 5,
  scale: 8,
  threshold: 0.42,
  radius: [2, 4],
  keepOut: [...CLEAR, { x: CRAG.x - 10, y: CRAG.y + 12, r: 5 }],
});
const hartwood = clumps({
  seed: 71,
  area: { x0: 250, y0: 4, x1: 392, y1: 72 },
  spacing: 11,
  scale: 38,
  threshold: 0.5,
  radius: [4, 9],
  keepOut: CLEAR,
});
const westWoods = clumps({
  seed: 73,
  area: { x0: 30, y0: 6, x1: 196, y1: 234 },
  spacing: 12,
  scale: 34,
  threshold: 0.58,
  radius: [4, 9],
  keepOut: CLEAR,
});
// The hedged road west, field gates open.
const hedges = [
  chain({ seed: 81, path: [{ x: 40, y: 109 }, { x: 96, y: 107 }, { x: 140, y: 110 }], radius: [2, 3], meander: 0.06, step: 2.2, gaps: [{ at: 0.5, width: 6 }] }),
  chain({ seed: 82, path: [{ x: 40, y: 131 }, { x: 96, y: 133 }, { x: 140, y: 130 }], radius: [2, 3], meander: 0.06, step: 2.2, gaps: [{ at: 0.35, width: 6 }] }),
];

const hardGround = [...crest, ...spurs.flat(), ...scree, ...crag, ...hedges.flat()];

export const OBSTACLES: Json[] = [
  ...crest.map((c, i) => circle(`crest-${i + 1}`, c, 'rock')),
  ...spurs.flat().map((c, i) => circle(`spur-${i + 1}`, c, 'rock')),
  ...awayFrom(crest, scree).map((c, i) => circle(`scree-${i + 1}`, c, 'rock')),
  ...awayFrom(crest, crag).map((c, i) => circle(`crag-${i + 1}`, c, 'rock')),
  ...hedges.flat().map((c, i) => circle(`hedge-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, hartwood).map((c, i) => circle(`hartwood-${i + 1}`, c, 'woods')),
  ...awayFrom(hardGround, westWoods).map((c, i) => circle(`ashwood-${i + 1}`, c, 'woods')),
  rect('dressing-tent', 176, 104, 6, 4, 'warehouse'),
  rect('farm', 90, 62, 8, 6, 'warehouse'),
  rect('barn', 64, 180, 9, 6, 'warehouse'),
  rect('shepherds-hut', 312, 72, 5, 4, 'warehouse'),
];

const SCENERY: Json[] = [
  { kind: 'cottage', pos: { x: CRAG.x - 16, y: CRAG.y + 2 }, width: 14, height: 10 },
  label('North pass', NORTH.x + 18, NORTH.y - 14),
  label('Road cut', CUT.x + 20, CUT.y - 14),
  label('South pass', SOUTH.x + 20, SOUTH.y + 22),
  label('Dressing station', STATION.x - 12, STATION.y - 26),
  label('North picket', NORTH_PICKET.x - 6, NORTH_PICKET.y - 14),
  label('The crag', CRAG.x - 4, CRAG.y - 22),
  label('Hartwood', 330, 20),
  label('Road west', 80, 122),
];

/** The crag as a lookout: whoever stands on it sees down the gullies to all three passes, not the roads beyond. */
const cragTop: Json = { kind: 'region', id: 'crag', shape: 'circle', pos: CRAG, radius: 6, vantage: 120 };

const REGIONS: Json[] = [
  { kind: 'region', id: 'aid-station', shape: 'circle', pos: STATION, radius: 5 },
  regionRect('north-picket', NORTH_PICKET.x, NORTH_PICKET.y, 16, 12),
  wayOut(regionRect('exit', 90, 120, 24, 240)),
  // The whole field, so the script can count the hunters still out (each party waits on the last one's).
  regionRect('field', WIDTH / 2, HEIGHT / 2, WIDTH, HEIGHT),
  // On the east edge, so whatever sets off from them comes on from beyond the map.
  regionRect('north-road', WIDTH - 2, 30, 4, 30),
  regionRect('east-road', WIDTH - 2, 150, 4, 24),
  regionRect('south-road', WIDTH - 2, 214, 4, 30),
  regionRect('north-pass', NORTH.x, NORTH.y, 30, 16),
  regionRect('road-cut', CUT.x, CUT.y, 30, 20),
  regionRect('south-pass', SOUTH.x, SOUTH.y, 30, 30),
  regionRect('south-gully', SOUTH_GULLY.x, SOUTH_GULLY.y, 16, 16),
  // East of each pass, where the wounded come over the ridge with the enemy at their heels.
  regionRect('north-mouth', 262, NORTH.y, 10, 10),
  regionRect('road-mouth', 262, CUT.y, 10, 10),
  regionRect('south-mouth', 262, 196, 10, 10),
  ...(['north', 'road', 'south'] as const).map(id => regionRect(`${id}-screen`, 260, id === 'north' ? NORTH.y : id === 'south' ? 196 : CUT.y, 114, 40)),
  regionRect('south-track', SOUTH_TRACK.x, SOUTH_TRACK.y, 20, 16),
  regionRect('road-west', ROAD_WEST.x, ROAD_WEST.y, 24, 24),
  cragTop,
];

/** The works' centre and radius: an arc round the ridge top, its back to the crest. */
const WORKS: Vec2 = { x: 200, y: 120 };
const WORKS_R = 36;
const onWorks = (deg: number): Vec2 => {
  const a = (deg * Math.PI) / 180;
  return { x: WORKS.x + Math.cos(a) * WORKS_R, y: WORKS.y + Math.sin(a) * WORKS_R };
};
/** Each gate in the works (degrees round the arc, east = 0, south = 90), the outpost out in front of it, and its label. */
const GATES = {
  north: { at: -97, outpost: { x: 191, y: 52 }, name: 'North gate', labelAt: { x: 178, y: 80 } },
  road: { at: 180, outpost: { x: 132, y: 120 }, name: 'Road gate', labelAt: { x: 150, y: 104 } },
  south: { at: 112, outpost: { x: 176, y: 194 }, name: 'South gate', labelAt: { x: 160, y: 150 } },
} as const;
const GATE_WIDTH = 8;
const RESERVE: Vec2 = { x: 252, y: 120 };
/** How many wait in the reserve (two files). */
const RESERVE_SIZE = 14;
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The banks of the works: short straight lengths from the crest, round the arc and on to the crest again, leaving the gates open. */
function works(): Json[] {
  const banks: { pos: Vec2; axis: Vec2; half: number }[] = [];
  /** Lay the line from `a` to `b` in banks no longer than 6. */
  const line = (a: Vec2, b: Vec2) => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.ceil(len / 6);
    const axis = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      banks.push({ pos: { x: round1(a.x + (b.x - a.x) * t), y: round1(a.y + (b.y - a.y) * t) }, axis, half: round1(len / n / 2 + 0.4) });
    }
  };
  // The north end runs east from the arc to the foot of the crest, leaving the crag outside.
  line({ x: 228, y: 89 }, onWorks(-75));
  // Round the arc from north-east to south-east by the west, broken at each gate.
  const gateHalf = ((GATE_WIDTH / 2) * 180) / (Math.PI * WORKS_R);
  const cuts = Object.values(GATES)
    .map((g) => (g.at + 360) % 360)
    .sort((a, b) => b - a);
  let from = 285;
  for (const g of [...cuts, 75 - gateHalf]) {
    const to = g + gateHalf;
    const steps = Math.ceil((from - to) / 9);
    for (let i = 0; i < steps; i++) line(onWorks(from - ((from - to) * i) / steps), onWorks(from - ((from - to) * (i + 1)) / steps));
    from = g - gateHalf;
  }
  // The south end runs east to the foot of the crest.
  line(onWorks(75), { x: 230, y: 159 });
  return banks.map((b, i) => ({
    kind: 'obstacle',
    id: `works-${i + 1}`,
    pos: b.pos,
    footprint: { kind: 'rect', halfWidth: b.half, halfHeight: 1.5, axis: { x: round1(b.axis.x * 1000) / 1000, y: round1(b.axis.y * 1000) / 1000 } },
    appearance: 'earthwork',
  }));
}

function units(side: string, name: string, at: readonly Vec2[], extra: Json = {}): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role: 'combatant', ...(side === 'A' ? { watch: 12 } : {}), ...extra }));
}

function ridgeMap(): Json {
  const company: Vec2[] = [];
  for (let group = 0; group < 2; group++) for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) company.push({ x: 186 + col * 4, y: 112 + group * 28 + row * 4 });
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'ridge',
      name: 'Ridge',
      description:
        'An escarpment winding north to south, its steep face to the east, broken at a narrow col in the north, the road cut and the broad south shoulder; rock spurs run east between them. The dressing station stands by the road behind the cut, the crag above it, the north picket above the col, and the hedged road runs west to safety.',
      scenery: [...SCENERY, label('Evacuation line', 90, 146)],
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 170, y: 120 }, radius: 10, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 366, y: 110 }, radius: 12, side: 'B' },
      ...REGIONS,
      ...(['north', 'road', 'south'] as const).map((id) => regionRect(`${id}-hunters`, 360, id === 'north' ? NORTH.y : id === 'south' ? SOUTH.y : CUT.y, 12, 12)),
      // Where the wounded rest, and the ground an enemy inside keeps them resting (see ridge.ts).
      { kind: 'region', id: 'station-yard', shape: 'circle', pos: { x: STATION.x - 2, y: STATION.y }, radius: 13 },
      { kind: 'region', id: 'station-danger', shape: 'circle', pos: STATION, radius: 45 },
      { kind: 'region', id: 'picket-danger', shape: 'circle', pos: NORTH_PICKET, radius: 45 },
      // The ground west of each pass: a follow-up company makes for the pass with the fewest of ours on it.
      ...(['north', 'road', 'south'] as const).map((id) => regionRect(`${id}-hold`, 205, id === 'north' ? 40 : id === 'south' ? 200 : 120, 120, 80)),
      ...[0, 1, 2].map((i) => ({ kind: 'unit', id: `wounded-${i + 1}`, pos: { x: STATION.x - 10, y: STATION.y - 3 + i * 3 }, side: 'A', role: 'civilian', wounded: true })),
      ...units('A', 'station-company', company, { hp: 64 }),
      ...units('A', 'north-picket', [-3, 3].flatMap((dy) => [{ x: NORTH_PICKET.x + 2, y: NORTH_PICKET.y + dy }, { x: NORTH_PICKET.x + 7, y: NORTH_PICKET.y + dy }]), { hp: 64 }),
      ...units('A', 'cut-post', [{ x: CUT.x - 16, y: CUT.y - 4 }, { x: CUT.x - 16, y: CUT.y + 4 }, { x: CUT.x - 20, y: CUT.y }], { hp: 64 }),
      ...units('A', 'south-watch', [{ x: SOUTH.x - 18, y: SOUTH.y - 4 }, { x: SOUTH.x - 18, y: SOUTH.y + 4 }, { x: SOUTH.x - 22, y: SOUTH.y }], { hp: 64 }),
      ...units('A', 'crag-watch', [{ x: CRAG.x - 2, y: CRAG.y }, { x: CRAG.x + 2, y: CRAG.y + 2 }], { hp: 64 }),
      ...OBSTACLES,
    ],
  };
}

function assaultMap(): Json {
  const ring: Vec2[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ring.push({ x: Math.round(RIDGE.x + Math.cos(a) * 8), y: Math.round(RIDGE.y + Math.sin(a) * 8) });
  }
  const pickets = (name: string, at: Vec2) => units('B', name, [{ x: at.x - 12, y: at.y - 3 }, { x: at.x - 12, y: at.y + 3 }], { guard: 8 });
  const banks = works();
  const bankCircles = banks.map((b) => ({ ...(b.pos as Vec2), r: ((b.footprint as { halfWidth: number }).halfWidth) + 1 }));
  // The dressing tent and the trees the works were cut through are gone.
  const ground = OBSTACLES.filter(
    (o) => o.id !== 'dressing-tent' && (o.appearance !== 'woods' || awayFrom(bankCircles, [{ ...(o.pos as Vec2), r: (o.footprint as { radius: number }).radius }]).length > 0),
  );
  const gates = Object.entries(GATES).flatMap(([id, g]) => {
    const gap = onWorks(g.at);
    const inward = { x: (WORKS.x - gap.x) / WORKS_R, y: (WORKS.y - gap.y) / WORKS_R };
    const inner = { x: round1(gap.x + inward.x * 8), y: round1(gap.y + inward.y * 8) };
    const across = { x: -inward.y, y: inward.x };
    return [
      { kind: 'region', id: `${id}-gate`, shape: 'circle', pos: { x: round1(gap.x), y: round1(gap.y) }, radius: GATE_WIDTH / 2 },
      { kind: 'region', id: `${id}-inner`, shape: 'circle', pos: inner, radius: 6 },
      // The ground behind the gate where its defenders stand: moved or broken as one.
      { kind: 'region', id: `${id}-works`, shape: 'circle', pos: inner, radius: 14 },
      { kind: 'region', id: `${id}-approach`, shape: 'circle', pos: g.outpost, radius: 14 },
      ...units('B', `${id}-gate-post`, [-2.5, 0, 2.5].map((k) => ({ x: round1(gap.x + across.x * k + inward.x), y: round1(gap.y + across.y * k + inward.y) })), { guard: 7 }),
      ...units('B', `${id}-outpost`, [-2.5, 0, 2.5].map((k) => ({ x: round1(g.outpost.x + across.x * k), y: round1(g.outpost.y + across.y * k) })), { guard: 6 }),
      label(g.name, g.labelAt.x, g.labelAt.y),
    ];
  });
  const reserve: Vec2[] = [];
  for (let row = 0; row < 2; row++) for (let col = 0; col < RESERVE_SIZE / 2; col++) reserve.push({ x: RESERVE.x - 2 + row * 4, y: round1(RESERVE.y + (col - (RESERVE_SIZE / 2 - 1) / 2) * 3.4) });
  const regions = REGIONS.filter((r) => ['north-road', 'east-road', 'south-road', 'north-pass', 'road-cut', 'south-pass', 'crag'].includes(r.id as string));
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'ridge-assault',
      name: 'Ridge',
      description:
        'The ridge again, held against you. The enemy has thrown up an earthwork round the ridge top, from the crag to the crest south of the road cut, broken only at the north, road and south gates, with an outpost out in front of each; their reserve waits behind the road cut.',
      scenery: [
        // The crag keeper's cottage stands clear of the works, north of the crag.
        ...SCENERY.filter((s) => s.text !== 'Dressing station' && s.text !== 'North picket').map((s) => (s.kind === 'cottage' ? { ...s, pos: { x: 202, y: 70 } } : s)),
        ...gates.filter((e) => e.kind === 'label'),
        label('Reserve', RESERVE.x + 10, RESERVE.y - 16),
      ],
    },
    entities: [
      { kind: 'capturePoint', id: 'ridge', pos: RIDGE, radius: 14, owner: 'B', requires: { A: ['ridge'], B: ['ridge'] } },
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 34, y: 120 }, radius: 12, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 366, y: 110 }, radius: 12, side: 'B' },
      ...regions,
      { kind: 'region', id: 'reserve', shape: 'circle', pos: RESERVE, radius: 12 },
      // The ridge as the player sees it — the capture point's drawn ring — short of where a reserve drawn to a gate digs in.
      // The crest is high ground: whoever stands on it strikes harder at anyone below.
      { kind: 'region', id: 'ridge-top', shape: 'circle', pos: RIDGE, radius: 14, ground: 'height' },
      // The road in from the west, where the player's later companies come up.
      { kind: 'region', id: 'west-road', shape: 'rect', pos: { x: 76, y: 124 }, width: 6, height: 40, owner: 'A', marked: false },
      ...gates.filter((e) => e.kind !== 'label'),
      ...units('B', 'crest-guard', ring, { guard: 19 }),
      ...pickets('north-pass-picket', NORTH),
      ...pickets('road-cut-picket', CUT),
      ...pickets('south-pass-picket', SOUTH),
      ...units('B', 'reserve', reserve, { guard: 6 }),
      ...ground,
      ...banks,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}ridge.json`, ridgeMap());
  if (!process.argv.includes('--evacuation-only')) write(`${root}ridge-assault.json`, assaultMap());
  console.log(`obstacles: ${OBSTACLES.length}; north pass ${JSON.stringify(NORTH)}, road cut ${JSON.stringify(CUT)}, south pass ${JSON.stringify(SOUTH)}`);
}
