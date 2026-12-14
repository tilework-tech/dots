/**
 * The water a bridge spans. A river is blocking `water` footprints with a walkable
 * gap at each crossing; drawn as they stand, the river stops at the deck's sides. The
 * river runs on under the deck as the convex hull of the nearest water piece on each
 * side of it, kept to the deck and a narrow margin either side so no bank is painted
 * over. Pure geometry, shared by the terrain art and the catalogue's tests.
 */
import type { MapScenery } from '../core/map';
import type { Obstacle } from '../core/obstacle';
import type { Vec2 } from '../core/vec2';
import { footprintBoundingRadius } from '../core/footprint';

type Bridge = Extract<MapScenery, { kind: 'bridge' }>;

/** Points on a circle's outline; enough that the hull's facets stay inside the bank. */
const CIRCLE_POINTS = 32;
/** How far past each side of the deck the river is drawn on, closing the notch where the banks part. */
const BANK_MARGIN = 0.5;

function outline(o: Obstacle): Vec2[] {
  const fp = o.footprint;
  if (fp.kind === 'circle') {
    return Array.from({ length: CIRCLE_POINTS }, (_, i) => {
      const a = (i / CIRCLE_POINTS) * Math.PI * 2;
      return { x: o.pos.x + Math.cos(a) * fp.radius, y: o.pos.y + Math.sin(a) * fp.radius };
    });
  }
  const ax = fp.axis;
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([u, v]) => ({
    x: o.pos.x + ax.x * u * fp.halfWidth - ax.y * v * fp.halfHeight,
    y: o.pos.y + ax.y * u * fp.halfWidth + ax.x * v * fp.halfHeight,
  }));
}

/** Andrew's monotone chain: clockwise on screen (y down), the winding of `rect` and `arc`, so it joins their nonzero fill. */
function convexHull(points: Vec2[]): Vec2[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: Vec2[]) => {
    const chain: Vec2[] = [];
    for (const p of list) {
      while (chain.length >= 2 && cross(chain[chain.length - 2]!, chain[chain.length - 1]!, p) <= 0) chain.pop();
      chain.push(p);
    }
    chain.pop();
    return chain;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** Sutherland–Hodgman: the part of a convex polygon where `inside` (a linear function) is ≥ 0. */
function clip(polygon: Vec2[], inside: (p: Vec2) => number): Vec2[] {
  const out: Vec2[] = [];
  polygon.forEach((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const da = inside(a), db = inside(b);
    if (da >= 0) out.push(a);
    if ((da >= 0) !== (db >= 0)) {
      const t = da / (da - db);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  });
  return out;
}

/** The water either side of a bridge: how far each side's nearest piece stands off the deck's axis, and the river's course across. */
export interface RiverBanks {
  /** Distance from the axis to the nearest piece on the deck's −v side, and on its +v side. */
  gaps: [number, number];
  /** Each side's nearest piece's centre, in deck coordinates (`v` across the river's course). */
  centres: [{ u: number; v: number }, { u: number; v: number }];
  /** The convex hull of those two pieces: the river's course where the bridge spans it. */
  hull: Vec2[];
}

/** Deck coordinates: `u` along the crossing, `v` across it (along the river). */
export function deckFrame(bridge: Bridge) {
  const ax = Math.cos(bridge.angle ?? 0), ay = Math.sin(bridge.angle ?? 0);
  return {
    local: (p: Vec2) => {
      const dx = p.x - bridge.pos.x, dy = p.y - bridge.pos.y;
      return { u: dx * ax + dy * ay, v: -dx * ay + dy * ax };
    },
    world: (u: number, v: number): Vec2 => ({ x: bridge.pos.x + ax * u - ay * v, y: bridge.pos.y + ay * u + ax * v }),
  };
}

/**
 * The river a bridge spans, or undefined when it has no water piece close on both sides
 * of its deck (a bridge over dry ground). Pieces switched off, and any piece centred on
 * the deck (a span that closes the crossing), are not the banks; nor is a piece further
 * than `reach` off the axis.
 */
export function riverBanks(bridge: Bridge, obstacles: readonly Obstacle[], reach = bridge.height * 1.5): RiverBanks | undefined {
  const { local } = deckFrame(bridge);
  const nearest: ({ gap: number; points: Vec2[]; centre: { u: number; v: number } } | undefined)[] = [undefined, undefined];
  for (const o of obstacles) {
    if (o.appearance !== 'water' || o.inactive) continue;
    const c = local(o.pos);
    if (Math.abs(c.u) > bridge.width / 2 + footprintBoundingRadius(o.footprint)) continue;
    if (Math.abs(c.u) <= bridge.width / 2 && Math.abs(c.v) <= bridge.height / 2) continue;
    const points = outline(o);
    const side = c.v < 0 ? 0 : 1;
    const gap = Math.min(...points.map(p => Math.abs(local(p).v)));
    if (gap > reach) continue;
    if (!nearest[side] || gap < nearest[side]!.gap) nearest[side] = { gap, points, centre: c };
  }
  const [a, b] = nearest;
  if (!a || !b) return undefined;
  return { gaps: [a.gap, b.gap], centres: [a.centre, b.centre], hull: convexHull([...a.points, ...b.points]) };
}

/** The part of a convex polygon inside the deck-coordinate box |u| ≤ halfU, vFrom ≤ v ≤ vTo. */
export function clipToDeck(bridge: Bridge, polygon: Vec2[], halfU: number, vFrom: number, vTo: number): Vec2[] {
  const { local } = deckFrame(bridge);
  let out = polygon;
  for (const edge of [(p: Vec2) => halfU - local(p).u, (p: Vec2) => halfU + local(p).u,
    (p: Vec2) => vTo - local(p).v, (p: Vec2) => local(p).v - vFrom]) out = clip(out, edge);
  return out;
}

/** The polygon of water to draw under `bridge` (and a hair past its sides), or undefined over dry ground. */
export function bridgeWater(bridge: Bridge, obstacles: readonly Obstacle[]): Vec2[] | undefined {
  const banks = riverBanks(bridge, obstacles);
  if (!banks) return undefined;
  const halfV = bridge.height / 2 + BANK_MARGIN;
  const water = clipToDeck(bridge, banks.hull, bridge.width / 2, -halfV, halfV);
  return water.length >= 3 ? water : undefined;
}
