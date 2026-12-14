import { describe, expect, it } from 'vitest';
import type { Obstacle } from '../core/obstacle';
import { footprintBlocksPoint } from '../core/footprint';
import { chain, type Circle } from './organic';
import { boatRun, circle, openings, spanRiver } from './map-json';
import { BOAT_LENGTH, trainCars, type TrainScenery } from '../render/trains';

/** A winding north–south river with one 12-wide crossing. */
const RIVER: Circle[] = chain({
  seed: 7,
  path: [{ x: 100, y: 0 }, { x: 96, y: 60 }, { x: 104, y: 120 }],
  radius: [4, 6],
  meander: 0.14,
  step: 0.75,
  gaps: [{ near: { x: 100, y: 60 }, width: 12 }],
});
const [CROSSING] = openings(RIVER, 1);

function laid(closedBy?: string) {
  const water = RIVER.map((c, i) => circle(`river-${i}`, c, 'water'));
  const { bridge, pieces } = spanRiver({ id: 'ford-bridge', pos: CROSSING!, width: 22, closedBy }, water);
  const obstacles = [...water, ...pieces] as unknown as Obstacle[];
  /** With `blown`, the bridge's own `closedBy` span is switched on. */
  const blocked = (x: number, y: number, blown = false) => obstacles.some((o) => o.appearance === 'water'
    && (!o.inactive || (blown && o.id === bridge.closedBy)) && footprintBlocksPoint(o.footprint, o.pos, x, y, 0));
  const onDeck = (x: number, y: number) => {
    const ax = Math.cos(bridge.angle ?? 0), ay = Math.sin(bridge.angle ?? 0);
    const dx = x - bridge.pos.x, dy = y - bridge.pos.y;
    return Math.abs(dx * ax + dy * ay) <= bridge.width / 2 && Math.abs(-dx * ay + dy * ax) <= bridge.height / 2;
  };
  const along = (u: number) => ({ x: bridge.pos.x + Math.cos(bridge.angle ?? 0) * u, y: bridge.pos.y + Math.sin(bridge.angle ?? 0) * u });
  return { bridge, blocked, onDeck, along };
}

/** Every point of the river's course through the crossing: from the last piece before it to the first after it, across its width. */
function riverCourse(): { x: number; y: number }[] {
  const before = RIVER.filter((c) => c.y < CROSSING!.y).at(-1)!, after = RIVER.find((c) => c.y > CROSSING!.y)!;
  const reach = Math.min(before.r, after.r) - 1;
  const points: { x: number; y: number }[] = [];
  for (let t = 0; t <= 1; t += 0.01) for (let side = -reach; side <= reach; side += 0.5) {
    points.push({ x: before.x + (after.x - before.x) * t + side, y: before.y + (after.y - before.y) * t });
  }
  return points;
}

describe('spanRiver', () => {
  it('lays the deck over the whole crossing: walking the river’s line from bank to bank, every step is the deck or water', () => {
    const { blocked, onDeck } = laid();
    for (const { x, y } of riverCourse()) expect(blocked(x, y) || onDeck(x, y), `(${x.toFixed(2)},${y.toFixed(2)})`).toBe(true);
  });

  it('keeps the crossing open: the deck’s middle line is clear of water from bank to bank', () => {
    const { bridge, blocked, along } = laid();
    for (let u = -bridge.width / 2; u <= bridge.width / 2; u += 0.5) {
      const { x, y } = along(u);
      expect(blocked(x, y), `(${x.toFixed(2)},${y.toFixed(2)})`).toBe(false);
    }
  });

  it('closes a blown bridge with water: once its span is on, no step across the river is dry', () => {
    const { blocked } = laid('span');
    for (const { x, y } of riverCourse()) expect(blocked(x, y, true), `(${x.toFixed(2)},${y.toFixed(2)})`).toBe(true);
  });
});

describe('boatRun', () => {
  const COURSE = [{ x: -16, y: 50 }, { x: 60, y: 50 }, { x: 100, y: 40 }];
  const MOORED_AT = { x: 100 - (40 / Math.hypot(40, 10)) * (BOAT_LENGTH / 2), y: 40 + (10 / Math.hypot(40, 10)) * (BOAT_LENGTH / 2) };
  const hullsAt = (legs: unknown[], seconds: number) => (legs as TrainScenery[]).flatMap((t) => trainCars(t, Math.round(seconds * 60)));
  const shuttle = (every: number) => boatRun({ course: COURSE, timerId: 'ferry', castOff: 40, moored: 10, sail: 20, every, count: 3 });

  it('runs one boat to and fro: it stands moored at each crossing, is gone between them, and is never out twice at once', () => {
    const legs = shuttle(50);
    for (let t = 0; t <= 40 + 2 * 50 + 25; t += 1 / 60) expect(hullsAt(legs, t).length, `${t.toFixed(2)} s`).toBeLessThanOrEqual(1);
    for (const at of [40, 90, 140]) {
      const moored = hullsAt(legs, at - 0.1);
      expect(moored, `${at} s`).toHaveLength(1);
      expect(Math.hypot(moored[0]!.pos.x - MOORED_AT.x, moored[0]!.pos.y - MOORED_AT.y), `${at} s`).toBeLessThan(0.01);
      expect(hullsAt(legs, at + 20 + 0.1), `${at} s`).toEqual([]);
    }
  });

  it('shows the boat on every moment of its turn about at the jetty, whatever its pace', () => {
    for (const sail of [17, 19.5, 20, 21, 23, 26]) {
      const legs = boatRun({ course: COURSE, timerId: 'ferry', castOff: 40, moored: 10, sail, every: 2 * sail + 10, count: 2 });
      for (const at of [40, 40 + 2 * sail + 10]) {
        for (let t = at - 1; t <= at + 1; t += 1 / 60) expect(hullsAt(legs, t), `sail ${sail}, ${t.toFixed(2)} s`).toHaveLength(1);
      }
    }
  });

  it('refuses crossings so close together that the next boat would set out before the last one has sailed out and turned about', () => {
    expect(() => shuttle(49)).toThrow(/every/);
  });
});
