/**
 * Shared pieces of the committed map generators (`gen-*.ts`): JSON builders for
 * obstacles, regions, labels and boat timetables, ground helpers over organic circles, and the
 * one-entity-per-line writer the campaign maps are stored in.
 */

import { writeFileSync } from 'node:fs';
import type { Circle } from './organic';
import type { Vec2 } from '../core/vec2';
import type { Obstacle } from '../core/obstacle';
import { footprintBlocksPoint } from '../core/footprint';
import { clipToDeck, deckFrame, riverBanks } from '../render/bridge-water';
import { BOAT_LENGTH } from '../render/trains';

export type Json = Record<string, unknown>;

export const circle = (id: string, c: Circle, appearance: string): Json => ({
  kind: 'obstacle',
  id,
  pos: { x: c.x, y: c.y },
  footprint: { kind: 'circle', radius: c.r },
  appearance,
});
export const rect = (id: string, x: number, y: number, hw: number, hh: number, appearance: string): Json => ({
  kind: 'obstacle',
  id,
  pos: { x, y },
  footprint: { kind: 'rect', halfWidth: hw, halfHeight: hh, axis: { x: 1, y: 0 } },
  appearance,
});
export const regionRect = (id: string, x: number, y: number, width: number, height: number): Json => ({
  kind: 'region',
  id,
  shape: 'rect',
  pos: { x, y },
  width,
  height,
});
/** A region drawn for the player as their way out (or other place to get to), always in their sight. */
export const wayOut = (region: Json): Json => ({ ...region, marked: true, owner: 'A' });

export const label = (text: string, x: number, y: number): Json => ({ kind: 'label', pos: { x, y }, text });

/** Circles of radius `r` every ~6 units along a polyline — ground a generator keeps open. */
export function along(points: readonly Vec2[], r: number): Circle[] {
  const out: Circle[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 6);
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n, r });
  }
  return out;
}

/** Midpoints of a chain's openings, in chain order; throws unless there are exactly `expected`. */
export function openings(circles: readonly Circle[], expected: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 1; i < circles.length; i++) {
    const a = circles[i - 1]!;
    const b = circles[i]!;
    if (Math.hypot(a.x - b.x, a.y - b.y) > a.r + b.r) out.push({ x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) });
  }
  if (out.length !== expected) throw new Error(`chain has ${out.length} openings, not ${expected}`);
  return out;
}

/** The pieces that do not sit on any of `taken` (trees kept off water and rock). */
export function awayFrom(taken: readonly Circle[], pieces: readonly Circle[]): Circle[] {
  return pieces.filter((p) => !taken.some((t) => Math.hypot(p.x - t.x, p.y - t.y) < t.r + p.r - 1));
}

/** Write a map with its head pretty-printed and one entity per line. */
export function write(path: string, map: Json): void {
  const { entities, ...head } = map as { entities: Json[] };
  const lines = entities.map((e) => `    ${JSON.stringify(e)}`);
  const top = JSON.stringify(head, null, 2).slice(0, -2);
  writeFileSync(path, `${top},\n  "entities": [\n${lines.join(',\n')}\n  ]\n}\n`);
}

const hundredths = (n: number): number => Math.round(n * 100) / 100;

/**
 * The angle at which a deck crosses the river square at `pos`: across the line from the
 * nearest water piece to the nearest one on the far side of `pos`.
 */
function squareTo(pos: Vec2, pieces: readonly Obstacle[]): number {
  const water = pieces.filter(p => p.appearance === 'water' && !p.inactive)
    .sort((a, b) => Math.hypot(a.pos.x - pos.x, a.pos.y - pos.y) - Math.hypot(b.pos.x - pos.x, b.pos.y - pos.y));
  const a = water[0];
  const b = water.find(p => a && (p.pos.x - pos.x) * (a.pos.x - pos.x) + (p.pos.y - pos.y) * (a.pos.y - pos.y) < 0);
  if (!a || !b) throw new Error(`no river either side of the bridge at ${pos.x},${pos.y}`);
  const dx = b.pos.x - a.pos.x, dy = b.pos.y - a.pos.y;
  // The deck runs across the river: of the two such angles, the one nearer to running east.
  const angle = Math.atan2(-dx, dy);
  return hundredths(Math.abs(angle) > Math.PI / 2 ? angle - Math.sign(angle) * Math.PI : angle);
}

type BridgeJson = { kind: 'bridge'; pos: Vec2; width: number; height: number; angle?: number; closedBy?: string };

/**
 * A bridge laid over the river `water` at a crossing, so the river runs on under it and
 * nothing but the deck crosses it. Unless given an angle, the deck crosses the river
 * square (see {@link squareTo}). The deck is made as broad as the crossing along its
 * middle line, and centred on it. The tapering pockets between each
 * side of the deck and those pieces' rounded ends become water banks, so the river meets
 * the deck square. With `closedBy`, a switched-off water span the size of the river under
 * the deck closes the crossing when a rule switches it on (the bridge blown): the river
 * comes back through. Returns the bridge scenery and the obstacles to add (banks `<id>-bank-<n>`).
 */
export function spanRiver(o: { id: string; pos: Vec2; width: number; angle?: number; closedBy?: string }, water: readonly Json[]): { bridge: BridgeJson; pieces: Json[] } {
  const pieces = water as unknown as Obstacle[];
  const probe: BridgeJson = { kind: 'bridge', pos: o.pos, width: o.width, height: 1, angle: o.angle ?? squareTo(o.pos, pieces) };
  const across = deckFrame(probe);
  // How far the crossing runs clear along the deck's middle line, either way from `pos`.
  const clear = (dir: -1 | 1) => {
    for (let v = 0; v <= o.width; v += 0.05) {
      const p = across.world(0, dir * v);
      if (pieces.some(w => w.appearance === 'water' && !w.inactive && footprintBlocksPoint(w.footprint, w.pos, p.x, p.y, 0))) return v;
    }
    throw new Error(`no river either side of the bridge at ${o.pos.x},${o.pos.y}`);
  };
  const [near, far] = [clear(-1), clear(1)];
  if (near + far === 0) throw new Error(`the bridge at ${o.pos.x},${o.pos.y} stands in the river, not in a crossing`);
  const centre = across.world(0, (far - near) / 2);
  const bridge: BridgeJson = { ...probe, pos: { x: hundredths(centre.x), y: hundredths(centre.y) }, height: hundredths(near + far),
    ...(o.closedBy === undefined ? {} : { closedBy: o.closedBy }) };
  const banks = riverBanks(bridge, pieces)!;
  const ax = Math.cos(bridge.angle ?? 0), ay = Math.sin(bridge.angle ?? 0);
  const { local, world } = deckFrame(bridge);
  const box = (id: string, polygon: Vec2[], extra: Json = {}): Json | undefined => {
    if (polygon.length < 3) return undefined;
    const us = polygon.map(p => local(p).u), vs = polygon.map(p => local(p).v);
    const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
    const c = world((u0 + u1) / 2, (v0 + v1) / 2);
    return { kind: 'obstacle', id, pos: { x: hundredths(c.x), y: hundredths(c.y) },
      footprint: { kind: 'rect', halfWidth: hundredths((u1 - u0) / 2), halfHeight: hundredths((v1 - v0) / 2), axis: { x: ax, y: ay } },
      appearance: 'water', ...extra };
  };
  const inside = (polygon: Vec2[], p: Vec2) => polygon.every((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >= 0;
  });
  // A side needs a bank where its share of the river's course is not all water already.
  const dry = (polygon: Vec2[]) => {
    if (polygon.length < 3) return false;
    const xs = polygon.map(p => p.x), ys = polygon.map(p => p.y);
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.25) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 0.25) {
      if (inside(polygon, { x, y }) && !pieces.some(p => !p.inactive && footprintBlocksPoint(p.footprint, p.pos, x, y, 0))) return true;
    }
    return false;
  };
  // Each bank reaches a little under the deck, so no sliver of ground opens between them.
  const half = bridge.height / 2, under = 0.25;
  const sides = [clipToDeck(bridge, banks.hull, bridge.width / 2, banks.centres[0].v, -half + under),
    clipToDeck(bridge, banks.hull, bridge.width / 2, half - under, banks.centres[1].v)];
  const out = sides.flatMap((side, i) => (dry(side) ? [box(`${o.id}-bank-${i + 1}`, side)] : [])).filter((p): p is Json => p !== undefined);
  if (o.closedBy !== undefined) {
    const span = box(o.closedBy, clipToDeck(bridge, banks.hull, bridge.width / 2, -half - 0.5, half + 0.5), { inactive: true });
    if (span) out.push(span);
  }
  return { bridge, pieces: out };
}

/**
 * A boat's round trip as two `train` timetables on `timerId`: in along `course` to its
 * mooring at the course's end, arriving `sail + moored` seconds before it casts off at
 * `castOff` (and every `every` seconds after, `count` times), standing there `moored`
 * seconds; then back out along the course reversed, from where the moored hull's centre
 * stands (half a hull short of the mooring), timed so that hull shows there just as the
 * moored one goes — the boat turns about rather than jumping. It is one boat: each crossing's
 * boat must be out of sight before the next comes in, so `every` is at least `2 · sail +
 * moored`. Derived points and times are rounded to hundredths.
 */
export function boatRun(o: { course: readonly Vec2[]; timerId: string; castOff: number; moored: number; sail: number; every?: number; count?: number }): Json[] {
  const [end, before] = [o.course.at(-1)!, o.course.at(-2)!];
  const leg = Math.hypot(end.x - before.x, end.y - before.y);
  if (o.castOff < o.moored + o.sail) throw new Error(`boatRun: casting off at ${o.castOff} s leaves no time to sail in and moor`);
  if (leg < BOAT_LENGTH / 2) throw new Error('boatRun: the last leg of the course is shorter than half a hull');
  if ((o.count ?? 1) > 1 && (o.every ?? 1) < 2 * o.sail + o.moored) {
    throw new Error(`boatRun: crossings every ${o.every ?? 1} s leave no time for one boat to sail out and back (${2 * o.sail + o.moored} s)`);
  }
  const mooredAt = {
    x: hundredths(end.x - ((end.x - before.x) / leg) * (BOAT_LENGTH / 2)),
    y: hundredths(end.y - ((end.y - before.y) / leg) * (BOAT_LENGTH / 2)),
  };
  const wayOut = [mooredAt, ...o.course.slice(0, -1).reverse()];
  const speed = wayOut.slice(1).reduce((n, p, i) => n + Math.hypot(p.x - wayOut[i]!.x, p.y - wayOut[i]!.y), 0) / o.sail;
  const timetable = { kind: 'train', vehicle: 'boat', timerId: o.timerId, everySeconds: o.every ?? 1, count: o.count ?? 1 };
  return [
    { ...timetable, points: o.course.map((p) => ({ ...p })), firstSeconds: hundredths(o.castOff - o.moored - o.sail), travelSeconds: o.sail, dwellSeconds: o.moored },
    // Rounded down, so the hull is on its way out at the very moment the moored one goes.
    { ...timetable, points: wayOut, firstSeconds: Math.floor((o.castOff - BOAT_LENGTH / 2 / speed) * 100) / 100, travelSeconds: o.sail },
  ];
}
