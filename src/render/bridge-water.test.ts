import { describe, expect, it } from 'vitest';
import type { MapScenery } from '../core/map';
import type { Obstacle } from '../core/obstacle';
import { circleFootprint, rectFootprint } from '../core/footprint';
import type { Vec2 } from '../core/vec2';
import { bridgeWater } from './bridge-water';

type Bridge = Extract<MapScenery, { kind: 'bridge' }>;

const circle = (id: string, x: number, y: number, r: number, appearance = 'water'): Obstacle =>
  ({ kind: 'obstacle', id, pos: { x, y }, footprint: circleFootprint(r), appearance });
const rect = (id: string, x: number, y: number, hw: number, hh: number): Obstacle =>
  ({ kind: 'obstacle', id, pos: { x, y }, footprint: rectFootprint(hw, hh), appearance: 'water' });

function inside(polygon: readonly Vec2[], p: Vec2): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

/** A north–south river of r6 circles every 6 units at x = 100, with a 10-wide gap at y = 50. */
const RIVER: Obstacle[] = [
  ...[14, 20, 26, 32, 39].map((y, i) => circle(`n-${i}`, 100, y, 6)),
  ...[61, 68, 74, 80, 86].map((y, i) => circle(`s-${i}`, 100, y, 6)),
];
const BRIDGE: Bridge = { kind: 'bridge', pos: { x: 100, y: 50 }, width: 20, height: 10 };

describe('bridgeWater', () => {
  it('runs the river on under the deck: the whole gap between the banks is water', () => {
    const water = bridgeWater(BRIDGE, RIVER)!;
    for (const y of [45.5, 50, 54.5]) for (const x of [94.5, 100, 105.5]) {
      expect(inside(water, { x, y }), `(${x},${y})`).toBe(true);
    }
  });

  it('stays within the river: no water on the banks under the deck or beside it', () => {
    const water = bridgeWater(BRIDGE, RIVER)!;
    for (const p of [{ x: 92, y: 50 }, { x: 108, y: 50 }, { x: 88, y: 50 }, { x: 112, y: 50 }]) {
      expect(inside(water, p), `(${p.x},${p.y})`).toBe(false);
    }
  });

  it('follows a bridge turned across an east–west moat of rects', () => {
    const moat = [rect('w', 80, 50, 15, 3), rect('e', 120, 50, 15, 3)];
    const water = bridgeWater({ kind: 'bridge', pos: { x: 100, y: 50 }, width: 18, height: 8, angle: Math.PI / 2 }, moat)!;
    expect(inside(water, { x: 100, y: 50 })).toBe(true);
    expect(inside(water, { x: 97, y: 49 })).toBe(true);
    for (const x of [96, 104]) expect(inside(water, { x, y: 50 })).toBe(true);
    for (const y of [44, 56]) expect(inside(water, { x: 100, y })).toBe(false);
  });

  it('draws no water under a bridge with no river beside it', () => {
    const woods = [circle('a', 100, 39, 6, 'woods'), circle('b', 100, 61, 6, 'woods')];
    const farRiver = RIVER.map((o) => ({ ...o, pos: { x: o.pos.x + 300, y: o.pos.y } }));
    expect(bridgeWater(BRIDGE, [...woods, ...farRiver])).toBeUndefined();
  });

  it('covers the same gap whether or not a span is switched on in it', () => {
    const span = rect('span', 100, 50, 6, 5);
    const off = bridgeWater(BRIDGE, [...RIVER, { ...span, inactive: true as const }])!;
    const on = bridgeWater(BRIDGE, [...RIVER, span])!;
    for (let x = 88; x <= 112; x += 1) for (let y = 40; y <= 60; y += 1) {
      expect(inside(on, { x, y }), `(${x},${y})`).toBe(inside(off, { x, y }));
    }
    expect(inside(on, { x: 100, y: 50 })).toBe(true);
  });
});
