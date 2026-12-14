/**
 * Generates the Wendle Bridges ground — `maps/campaign/wendle.json` — from the organic
 * terrain toolkit. The JSON is what ships; rerun this only to change the ground:
 *
 *   npx tsx src/tools/gen-wendle.ts
 *
 * The Wendle delta: three channels of the river run north to south across the map, each
 * crossed by one bridge on the road west — the east bridge, the middle bridge and the west
 * bridge — and the middle channel also by a ford far to the north. Between the channels,
 * water meadows with willows and reeds; west of the last channel, the town of Wendle and
 * safety. Each bridge's span is a switched-off obstacle (`bridge-<n>-rubble`) the mission
 * switches on when it is blown.
 */

import { fileURLToPath } from 'node:url';
import { along, awayFrom, circle, label, openings, rect, regionRect, spanRiver, wayOut, write } from './map-json';
import type { Json } from './map-json';
import { chain, clumps } from './organic';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';

const WIDTH = 440;
/** Half a bridge's deck, west of its centre: ours standing on a deck count as still east of it, since a blown deck shoves them to the far bank. */
const DECK = 8;
/** Where a bridge's charge is fired (the sapper's marker), from the bridge's centre: on the west bank, off the road, so marching past never fires it. */
const CHARGE = { x: -24, y: -26 };
const HEIGHT = 260;

/** A channel of the river from the north edge to the south, crossed at the road (and, for the middle one, at a ford). */
function channel(seed: number, x: number, ford: boolean): Circle[] {
  return chain({
    seed,
    path: [{ x: x + 4, y: -10 }, { x: x - 6, y: 70 }, { x: x + 6, y: 130 }, { x: x - 4, y: 200 }, { x: x + 4, y: HEIGHT + 10 }],
    radius: [5, 8],
    meander: 0.16,
    step: 0.75,
    gaps: [{ near: { x, y: 130 }, width: 10 }, ...(ford ? [{ near: { x, y: 24 }, width: 6 }] : [])],
  });
}

const east = channel(261, 336, false);
const middle = channel(263, 232, true);
const west = channel(265, 128, false);
const [EAST_BRIDGE] = openings(east, 1) as [Vec2];
const [FORD, MIDDLE_BRIDGE] = openings(middle, 2) as [Vec2, Vec2];
const [WEST_BRIDGE] = openings(west, 1) as [Vec2];
const BRIDGES = [EAST_BRIDGE, MIDDLE_BRIDGE, WEST_BRIDGE];

const ROAD: Vec2[] = [{ x: WIDTH, y: 132 }, { x: 390, y: 128 }, EAST_BRIDGE, { x: 290, y: 136 }, MIDDLE_BRIDGE, { x: 180, y: 126 }, WEST_BRIDGE, { x: 70, y: 130 }, { x: 0, y: 130 }];
const FORD_TRACK: Vec2[] = [{ x: 290, y: 136 }, { x: 270, y: 60 }, FORD, { x: 200, y: 40 }, { x: 180, y: 126 }];
const CLEAR: Circle[] = [
  ...BRIDGES.flatMap(b => ['north', 'south'].flatMap(side => {
    const y = side === 'north' ? 80 : 180;
    const edgeY = side === 'north' ? 44 : 216;
    return along([{ x: b.x + 92, y: edgeY }, { x: b.x + 38, y: side === 'north' ? 50 : 210 },
      { x: b.x + 10, y }, { x: b.x + 10, y: b.y }, b], 10);
  })),
  ...along(ROAD, 7),
  ...along(FORD_TRACK, 5),
  ...BRIDGES.flatMap((b) => [{ x: b.x - 16, y: b.y, r: 9 }, { x: b.x + 16, y: b.y, r: 9 }]),
  { x: 386, y: 128, r: 24 },
  { x: 424, y: 116, r: 14 },
  ...[[286, 10], [286, 250], [180, 10], [180, 250]].map(([x, y]) => ({ x: x!, y: y!, r: 12 })),
  { x: 40, y: 130, r: 30 },
];

const willows = clumps({ seed: 271, area: { x0: 140, y0: 4, x1: 436, y1: 256 }, spacing: 12, scale: 30, threshold: 0.56, radius: [4, 8], keepOut: CLEAR });
const reeds = clumps({ seed: 273, area: { x0: 140, y0: 4, x1: 436, y1: 256 }, spacing: 9, scale: 18, threshold: 0.64, radius: [3, 5], keepOut: CLEAR });
const water = [...east, ...middle, ...west];
const keepOffWater = (c: Circle) => !water.some((w) => Math.hypot(c.x - w.x, c.y - w.y) < w.r + c.r + 2);

const CHANNELS = water.map((c, i) => circle(`channel-${i + 1}`, c, 'water'));
/** The bridges over the channels; each one's span, switched off until it is blown, puts the channel back. */
const SPANS = BRIDGES.map((b, i) => spanRiver({ id: `bridge-${i + 1}`, pos: b, width: 18, closedBy: `bridge-${i + 1}-rubble` }, CHANNELS));

export const OBSTACLES: Json[] = [
  ...CHANNELS,
  ...awayFrom(water, willows).filter(keepOffWater).map((c, i) => circle(`willow-${i + 1}`, c, 'woods')),
  ...awayFrom(water, reeds).filter(keepOffWater).map((c, i) => circle(`reeds-${i + 1}`, c, 'reeds')),
  ...SPANS.flatMap((s) => s.pieces),
  ...[[-18, -22], [8, -26], [-20, 18], [10, 22], [26, -2]].map(([dx, dy], i) => rect(`wendle-house-${i + 1}`, 52 + dx!, 130 + dy!, 6, 4, 'warehouse')),
];

const SCENERY: Json[] = [
  label('Wendle', 52, 162),
  label('East bridge', EAST_BRIDGE.x, EAST_BRIDGE.y - 18),
  label('Middle bridge', MIDDLE_BRIDGE.x, MIDDLE_BRIDGE.y - 18),
  label('West bridge', WEST_BRIDGE.x, WEST_BRIDGE.y - 18),
  label('The ford', FORD.x + 12, FORD.y + 12),
  ...SPANS.map((s) => s.bridge),
];

function units(side: string, name: string, at: readonly Vec2[], role = 'combatant'): Json[] {
  return at.map((p, i) => ({ kind: 'unit', id: `${name}-${i + 1}`, pos: p, side, role, ...(side === 'A' ? role === 'combatant' ? { watch: 12, hp: 42 } : { hp: 28 } : {}) }));
}
const block = (c: Vec2, cols: number, rows: number): Vec2[] => {
  const out: Vec2[] = [];
  for (let r = 0; r < rows; r++) for (let k = 0; k < cols; k++) out.push({ x: c.x - (cols - 1) * 2 + k * 4, y: c.y - (rows - 1) * 2 + r * 4 });
  return out;
};

function wendleMap(): Json {
  return {
    version: 1,
    bounds: { width: WIDTH, height: HEIGHT },
    symmetry: 'none',
    presentation: {
      id: 'wendle',
      name: 'Wendle Bridges',
      description:
        'The Wendle delta: three channels of the river, each crossed by one bridge on the road west, the middle one also by a ford far to the north; water meadows of willow and reed between them, and the town of Wendle west of the last channel.',
      scenery: SCENERY,
    },
    entities: [
      { kind: 'spawnZone', id: 'spawn-A', pos: { x: 24, y: 130 }, radius: 8, side: 'A' },
      { kind: 'spawnZone', id: 'spawn-B', pos: { x: 424, y: 112 }, radius: 8, side: 'B' },
      // On the map's edge, so the pursuit and the stragglers come on from beyond it.
      ...BRIDGES.flatMap((b, i) => ['north', 'south'].flatMap(side => {
        const y = side === 'north' ? 80 : 180;
        // These banks curve inward beside the middle and western approaches.
        const screenX = b.x + (i === 1 && side === 'south' ? 16 : 10);
        const pursuitX = b.x + (i === 1 && side === 'south' ? 91 : i === 2 && side === 'north' ? 87 : 92);
        return [
          regionRect(`${side}-screen-${i + 1}`, screenX, y, 10, 10),
          regionRect(`${side}-outer-${i + 1}`, b.x + 38, side === 'north' ? 50 : 210, 10, 10),
          regionRect(`${side}-outer-watch-${i + 1}`, b.x + 38, side === 'north' ? 50 : 210, 40, 40),
          regionRect(`${side}-watch-${i + 1}`, b.x + 20, y, 60, 70),
          regionRect(`${side}-tail-${i + 1}`, b.x + 68, side === 'north' ? 44 : 216, 8, 8),
          regionRect(`${side}-pursuit-${i + 1}`, pursuitX, side === 'north' ? 44 : 216, 8, 8),
        ];
      })),
      regionRect('east-road', WIDTH - 26, 150, 4, 20),
      regionRect('north-meadow', 410, 2, 20, 4),
      regionRect('south-meadow', 410, HEIGHT - 2, 20, 4),
      // Between the channels, where raiders come in on the flanks of the retreat.
      regionRect('north-middle', 286, 2, 16, 4),
      regionRect('south-middle', 286, HEIGHT - 2, 16, 4),
      regionRect('north-west', 180, 2, 16, 4),
      regionRect('south-west', 180, HEIGHT - 2, 16, 4),
      // Each bridge's charge point (where a sapper fires it), marked while its stage is on: on the
      // west bank beside the road, never on it, so a company or a sapper walking west over the bridge
      // never fires it by passing; all of it is west of the line below.
      ...BRIDGES.map((b, i) => ({ ...regionRect(`bridge-${i + 1}-west`, b.x + CHARGE.x, b.y + CHARGE.y, 12, 12), owner: 'A', marked: false })),
      // All the ground east of each bridge's west end, its deck included, to the map's east edge.
      ...BRIDGES.map((b, i) => regionRect(`beyond-${i + 1}`, (b.x - DECK + WIDTH) / 2, HEIGHT / 2, WIDTH - (b.x - DECK), HEIGHT)),
      regionRect('ford-muster', FORD.x - 28, FORD.y + 8, 36, 36),
      regionRect('south-muster', 180, 200, 36, 36),
      regionRect('ford-watch', FORD.x, FORD.y, 60, 44),
      regionRect('middle-watch', MIDDLE_BRIDGE.x, MIDDLE_BRIDGE.y, 80, 44),
      regionRect('ford-crossing', FORD.x, FORD.y, 6, 6),
      regionRect('ford-west', FORD.x - 28, FORD.y + 8, 8, 8),
      regionRect('west-approach', WEST_BRIDGE.x + 32, WEST_BRIDGE.y, 12, 12),
      regionRect('town', 60, 130, 120, 260),
      // The far side of the town, where the army's stragglers are safe home.
      wayOut(regionRect('tail-home', 8, 130, 16, 60)),
      ...units('A', 'north-company', block({ x: 386, y: 80 }, 3, 3)),
      ...units('A', 'south-company', block({ x: 386, y: 180 }, 3, 3)),
      ...units('A', 'sapper', [{ x: 358, y: 120 }, { x: 358, y: 127 }, { x: 358, y: 134 }, { x: 358, y: 141 }], 'civilian'),
      ...OBSTACLES,
    ],
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../maps/campaign/', import.meta.url));
  write(`${root}wendle.json`, wendleMap());
  console.log(`obstacles: ${OBSTACLES.length}; bridges ${JSON.stringify(BRIDGES)} ford ${JSON.stringify(FORD)}`);
}
