import { describe, expect, it } from 'vitest';
import { createObstacle } from '../core/obstacle';
import { rectFootprint } from '../core/footprint';
import type { Vec2 } from '../core/vec2';
import { mountainLines } from './contours';

const rock = (x: number, y: number, radius: number) =>
  createObstacle({ pos: { x, y }, footprint: { kind: 'circle', radius }, appearance: 'rock' });

/** How far inside the union of `circles` a point is: negative outside it. */
function depthIn(p: Vec2, circles: readonly { pos: Vec2; footprint: { kind: string; radius?: number } }[]): number {
  return Math.max(...circles.map((c) => c.footprint.radius! - Math.hypot(p.x - c.pos.x, p.y - c.pos.y)));
}

/** Where a line's polylines cross the segment from `a` to `b`, as distances from `a`. */
function crossings(lines: readonly Vec2[][], a: Vec2, b: Vec2): number[] {
  const found: number[] = [];
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i]!, q = line[i + 1]!;
      const ex = q.x - p.x, ey = q.y - p.y;
      const denom = dx * ey - dy * ex;
      if (denom === 0) continue;
      const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / denom;
      const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / denom;
      if (t >= 0 && t <= 1 && u >= 0 && u < 1) found.push(t * Math.hypot(dx, dy));
    }
  }
  return found.sort((m, n) => m - n);
}

/** Every line's points, with extra points every half unit along each segment. */
function along(lines: readonly Vec2[][]): Vec2[] {
  const points: Vec2[] = [];
  for (const line of lines) {
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i]!, q = line[i + 1]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 0.5));
      for (let k = 0; k < steps; k++) points.push({ x: p.x + ((q.x - p.x) * k) / steps, y: p.y + ((q.y - p.y) * k) / steps });
    }
    if (line.length > 0) points.push(line[line.length - 1]!);
  }
  return points;
}

/** Whether a closed loop's first and last points meet. */
const closed = (loop: readonly Vec2[]) =>
  Math.hypot(loop[0]!.x - loop[loop.length - 1]!.x, loop[0]!.y - loop[loop.length - 1]!.y) < 1e-9;

/** The sharpest change of heading (degrees) along any `span` units of a loop. */
function sharpestTurn(loop: readonly Vec2[], span: number): number {
  // Resample at even steps of arc length so the measure doesn't depend on vertex spacing.
  const step = 0.25;
  const even: Vec2[] = [loop[0]!];
  let carry = 0;
  for (let i = 0; i + 1 < loop.length; i++) {
    const p = loop[i]!, q = loop[i + 1]!;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    let at = step - carry;
    while (at <= length) {
      even.push({ x: p.x + ((q.x - p.x) * at) / length, y: p.y + ((q.y - p.y) * at) / length });
      at += step;
    }
    carry = length - (at - step);
  }
  // The loop closes on its first point; don't sample it twice.
  const last = even[even.length - 1]!;
  if (Math.hypot(last.x - even[0]!.x, last.y - even[0]!.y) < step / 2) even.pop();
  const heading = (i: number) => {
    const p = even[i % even.length]!, q = even[(i + 1) % even.length]!;
    return Math.atan2(q.y - p.y, q.x - p.x);
  };
  const window = Math.round(span / step);
  let worst = 0;
  for (let i = 0; i < even.length; i++) {
    let turn = heading(i + window) - heading(i);
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    worst = Math.max(worst, Math.abs((turn * 180) / Math.PI));
  }
  return worst;
}

describe('mountainLines', () => {
  const WORLD = { width: 260, height: 200 };
  // Greyfang's ridges: a straight row of equal circles, overlapping into a beaded bar 28 wide.
  const beads = Array.from({ length: 12 }, (_, i) => rock(40 + i * 16, 100, 14));

  it('draws a lone crag as one closed edge close to its footprint', () => {
    const { outline } = mountainLines([rock(130, 100, 20)], WORLD);

    expect(outline).toHaveLength(1);
    expect(closed(outline[0]!)).toBe(true);
    for (const p of along(outline)) {
      const r = Math.hypot(p.x - 130, p.y - 100);
      expect(r).toBeGreaterThan(18);
      expect(r).toBeLessThan(21);
    }
  });

  it('keeps the drawn edge honest: never over standable ground by more than a unit, nor far inside the rock', () => {
    const { outline } = mountainLines(beads, WORLD);

    expect(outline.length).toBeGreaterThan(0);
    for (const p of along(outline)) {
      expect(depthIn(p, beads)).toBeGreaterThan(-1);
      expect(depthIn(p, beads)).toBeLessThan(2.5);
    }
  });

  it('leaves a gap a dot can walk through open on the map, even between flat faces', () => {
    // Dots are 2 wide; two cliff faces 2 apart leave a lane a dot fits through.
    const faces = [
      createObstacle({ pos: { x: 100, y: 100 }, footprint: rectFootprint(10, 40), appearance: 'rock' }),
      createObstacle({ pos: { x: 122, y: 100 }, footprint: rectFootprint(10, 40), appearance: 'rock' }),
    ];

    const { outline } = mountainLines(faces, WORLD);

    expect(outline).toHaveLength(2);
    const lane = along(outline).filter((p) => Math.abs(p.y - 100) < 30 && Math.abs(p.x - 111) < 0.5);
    expect(lane).toEqual([]);
  });

  it('draws a beaded row as one ridge, its rings running along it rather than round each bead', () => {
    const { outline, rings } = mountainLines(beads, WORLD);

    // Right across the ridge, through a bead's centre and through the notch beside it.
    const throughBead = crossings(rings, { x: 120, y: 84 }, { x: 120, y: 116 });
    const throughNotch = crossings(rings, { x: 128, y: 84 }, { x: 128, y: 116 });
    expect(outline).toHaveLength(1);
    expect(throughBead.length).toBeGreaterThanOrEqual(4);
    expect(throughNotch.length).toBe(throughBead.length);
    for (const p of along(rings)) expect(depthIn(p, beads)).toBeGreaterThan(0.5);
  });

  it('smooths the cusps between beads out of the edge', () => {
    const { outline } = mountainLines(beads, WORLD);

    // The union itself turns about 70° at each notch.
    expect(outline).toHaveLength(1);
    for (const loop of outline) expect(sharpestTurn(loop, 2)).toBeLessThan(40);
  });

  it('gives even a narrow ridge a crest ring', () => {
    // Eight wide: no fixed depth a broad massif is ringed at fits inside it.
    const ridge = createObstacle({ pos: { x: 130, y: 100 }, footprint: rectFootprint(60, 4), appearance: 'rock' });

    const { rings } = mountainLines([ridge], WORLD);

    const across = crossings(rings, { x: 130, y: 104 }, { x: 130, y: 96 });
    expect(across.length).toBeGreaterThanOrEqual(1);
    for (const at of across) expect(Math.abs(at - 4)).toBeLessThan(3);
  });

  it('runs each ring unbroken along a long ridge of even width', () => {
    for (const halfWidth of [3, 4, 5, 6, 8]) {
      const ridge = createObstacle({ pos: { x: 130, y: 100 }, footprint: rectFootprint(100, halfWidth), appearance: 'rock' });

      const { rings } = mountainLines([ridge], WORLD);

      const reach = (line: Vec2[]) => Math.max(...line.map((p) => p.x)) - Math.min(...line.map((p) => p.x));
      expect(rings.length).toBeGreaterThan(0);
      for (const line of rings) expect(reach(line)).toBeGreaterThan(150);
    }
  });

  it('never draws a ring across the drawn edge', () => {
    const { outline, rings } = mountainLines(beads, WORLD);

    const edges = outline.flatMap((loop) => loop.slice(1).map((q, i) => [loop[i]!, q] as const));
    for (const line of rings) expect(edges.filter(([a, b]) => crossings([line], a, b).length > 0)).toEqual([]);
  });

  it('draws no edge along the map edge where rock runs off the map', () => {
    // Deep where it leaves the map, as Kestrel's mountain is.
    const shelf = createObstacle({ pos: { x: 130, y: 180 }, footprint: rectFootprint(80, 40), appearance: 'rock' });

    const { outline } = mountainLines([shelf], WORLD);

    expect(outline.length).toBeGreaterThan(0);
    // Each edge closes out of sight beyond the map, so filling it never cuts a straight line across.
    for (const loop of outline) expect(closed(loop)).toBe(true);
    const onMap = along(outline).filter((p) => p.x >= 0 && p.x <= 260 && p.y >= 0 && p.y <= 200);
    expect(onMap.length).toBeGreaterThan(0);
    // Only the shelf's own sides, at x 50 and 210, come down to the map's edge.
    for (const p of onMap.filter((q) => q.y >= 197)) expect(Math.min(Math.abs(p.x - 50), Math.abs(p.x - 210))).toBeLessThan(3);
  });

  it('draws nothing for water, walls or rock that is not there yet', () => {
    const lake = createObstacle({ pos: { x: 130, y: 100 }, footprint: { kind: 'circle', radius: 30 }, appearance: 'water' });
    const keep = createObstacle({ pos: { x: 60, y: 60 }, footprint: rectFootprint(20, 20), appearance: 'stone-wall' });
    const rockfall = createObstacle({ pos: { x: 200, y: 60 }, footprint: { kind: 'circle', radius: 20 }, appearance: 'rock', inactive: true });

    expect(mountainLines([lake, keep, rockfall], WORLD)).toEqual({ outline: [], rings: [] });
  });

});
