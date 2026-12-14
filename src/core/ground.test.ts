import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import type { Ground, Region } from './entities';
import { Simulation } from './simulation';

const DT = 1 / 60;
const run = (sim: Simulation, seconds: number) => { for (let i = 0; i < seconds * 60; i++) sim.step(DT); };
const rect = (id: string, x: number, y: number, w: number, h: number, ground?: Ground): Region =>
  ({ kind: 'region', shape: 'rect', id, pos: { x, y }, width: w, height: h, ...(ground === undefined ? {} : { ground }) });

/** Two equal lines of 8 facing each other across x = 50; the A line stands on `groundA`, B's on `groundB`. */
function lineFight(groundA: Ground | undefined, groundB: Ground | undefined, jitter: number) {
  const regions = [rect('a-side', 45, 50, 10, 40, groundA), rect('b-side', 55, 50, 10, 40, groundB)];
  const sim = new Simulation({ regions, regenPerSecond: 0 });
  let id = 0;
  for (let k = 0; k < 8; k++) {
    sim.addDot(createDot({ id: id++, side: 'A', pos: { x: 48.9, y: 40 + k * 2.2 + jitter * ((k % 3) - 1) * 0.1 }, target: { x: 51, y: 40 + k * 2.2 }, maxHp: 20 }));
    sim.addDot(createDot({ id: id++, side: 'B', pos: { x: 51.1, y: 40 + k * 2.2 - jitter * ((k % 2) - 0.5) * 0.1 }, target: { x: 49, y: 40 + k * 2.2 }, maxHp: 20 }));
  }
  run(sim, 30);
  const alive = (s: string) => sim.dots.filter((d) => d.side === s && d.hp > 0).length;
  return { a: alive('A'), b: alive('B') };
}

describe('ground', () => {
  it('wins an equal fight for the side on height at least 8 times in 10', () => {
    let wins = 0;
    for (let j = 0; j < 10; j++) {
      const { a, b } = lineFight('height', undefined, j);
      if (a > b) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(8);
  });

  it('gives no edge to two sides both on height', () => {
    const { a, b } = lineFight('height', 'height', 0);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });

  it('wins an equal fight for the side in cover', () => {
    let wins = 0;
    for (let j = 0; j < 10; j++) {
      const { a, b } = lineFight('cover', undefined, j);
      if (a > b) wins++;
    }
    expect(wins).toBeGreaterThanOrEqual(8);
  });

  it('takes blows in cover at 0.7 of their weight', () => {
    const hits = (ground?: Ground) => {
      const sim = new Simulation({ regions: [rect('wood', 10, 10, 10, 10, ground)], regenPerSecond: 0, maxSpeed: 0 });
      const target = sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 10, y: 10 }, maxHp: 100 }));
      sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 12, y: 10 }, maxHp: 100 }));
      run(sim, 1);
      return 100 - target.hp;
    };
    expect(hits('cover') / hits()).toBeCloseTo(0.7, 5);
  });

  it('slows a march across slow ground to 0.6 of its pace', () => {
    const crossing = (ground?: Ground) => {
      const sim = new Simulation({ regions: [rect('marsh', 50, 50, 200, 200, ground)] });
      const dot = sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 50 }, target: { x: 100, y: 50 } }));
      run(sim, 2);
      return dot.pos.x;
    };
    expect(crossing('slow') / crossing()).toBeCloseTo(0.6, 1);
  });

  it('plays a map whose regions have no ground exactly as one with no regions', () => {
    const play = (regions: Region[]) => lineFight(undefined, undefined, 3) && (() => {
      const sim = new Simulation({ regions, regenPerSecond: 0 });
      for (let k = 0; k < 6; k++) {
        sim.addDot(createDot({ id: k, side: 'A', pos: { x: 40, y: 40 + k * 3 }, target: { x: 60, y: 45 } }));
        sim.addDot(createDot({ id: 10 + k, side: 'B', pos: { x: 60, y: 40 + k * 3 }, target: { x: 40, y: 45 } }));
      }
      run(sim, 10);
      return sim.dots.map((d) => [d.pos.x, d.pos.y, d.hp]);
    })();
    expect(play([rect('a', 45, 50, 10, 40)])).toEqual(play([]));
  });
});
