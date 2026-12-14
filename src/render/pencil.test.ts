import { describe, expect, it } from 'vitest';
import { DRAW_ON_SECONDS, drawnFraction, markSeed, sketchHatch, sketchRing, sketchStroke, wobble } from './pencil';
import type { Canvas2D } from './renderer';

/** A surface that records the points of each painted path and its paint. */
function recorder() {
  const paths: { op: string; style: string; width: number; points: { x: number; y: number }[]; subpaths: number }[] = [];
  let points: { x: number; y: number }[] = [];
  let subpaths = 0;
  const ctx: Canvas2D = {
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    fillRect: () => {}, arc: () => {}, setLineDash: () => {},
    beginPath: () => { points = []; subpaths = 0; },
    moveTo: (x, y) => { points.push({ x, y }); subpaths++; },
    lineTo: (x, y) => { points.push({ x, y }); },
    fill: () => { paths.push({ op: 'fill', style: ctx.fillStyle, width: ctx.lineWidth, points, subpaths }); },
    stroke: () => { paths.push({ op: 'stroke', style: ctx.strokeStyle, width: ctx.lineWidth, points, subpaths }); },
  };
  return { ctx, paths };
}

const style = { ink: '#254d85', alpha: 0.9, width: 3, seed: 5 };
const line = [{ x: 0, y: 0 }, { x: 200, y: 0 }];

describe('a pencil stroke', () => {
  it('is drawn the same way every frame for the same mark, and differently for another mark', () => {
    const a = recorder(), b = recorder(), c = recorder();
    sketchStroke(a.ctx, line, style);
    sketchStroke(b.ctx, line, style);
    sketchStroke(c.ctx, line, { ...style, seed: 6 });
    expect(a.paths).toEqual(b.paths);
    expect(c.paths).not.toEqual(a.paths);
  });

  it('wavers by hand round the line without wandering off it', () => {
    const { ctx, paths } = recorder();
    sketchStroke(ctx, line, style);
    const body = paths.find((p) => p.op === 'fill')!;
    const ys = body.points.map((p) => p.y);
    expect(Math.max(...ys.map(Math.abs))).toBeLessThan(5);
    expect(new Set(ys.map((y) => y.toFixed(1))).size).toBeGreaterThan(10);
  });

  it('presses harder in some places than others', () => {
    const { ctx, paths } = recorder();
    sketchStroke(ctx, [{ x: 0, y: 0 }, { x: 400, y: 0 }], style);
    const body = paths.find((p) => p.op === 'fill')!.points;
    const half = body.length / 2;
    // The outline runs out along one edge and back along the other: widths pair up end to end.
    const widths = body.slice(4, half - 4).map((p, i) => Math.abs(p.y - body[body.length - 1 - (i + 4)]!.y));
    expect(Math.max(...widths) - Math.min(...widths)).toBeGreaterThan(0.5);
  });

  it('runs on past its ends, as a quick pencil line does', () => {
    const { ctx, paths } = recorder();
    sketchStroke(ctx, line, style);
    const xs = paths.find((p) => p.op === 'fill')!.points.map((p) => p.x);
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(200);
  });

  it('draws on from its start: only the first part while the pencil is still moving, nothing before it starts', () => {
    const part = recorder(), none = recorder();
    sketchStroke(part.ctx, line, { ...style, progress: 0.4 });
    sketchStroke(none.ctx, line, { ...style, progress: 0 });
    expect(Math.max(...part.paths[0]!.points.map((p) => p.x))).toBeLessThan(100);
    expect(none.paths).toHaveLength(0);
  });

  it('breaks into graphite dashes when asked', () => {
    const { ctx, paths } = recorder();
    sketchStroke(ctx, line, { ...style, dash: [8, 6] });
    expect(paths[0]!.subpaths).toBeGreaterThan(8);
  });
});

describe('a pencil ring', () => {
  it('goes all the way round and on past where it began', () => {
    const { ctx, paths } = recorder();
    sketchRing(ctx, 0, 0, 40, style);
    const body = paths.find((p) => p.op === 'fill')!.points;
    const turns = new Set(body.map((p) => Math.floor(((Math.atan2(p.y, p.x) + Math.PI) / (2 * Math.PI)) * 16)));
    expect(turns.size).toBe(16);
    for (const p of body) expect(Math.abs(Math.hypot(p.x, p.y) - 40)).toBeLessThan(6);
  });
});

describe('pencil hatching', () => {
  it('fills a disc with slanted parallel lines that stay inside it', () => {
    const { ctx, paths } = recorder();
    sketchHatch(ctx, 0, 0, 30, { ...style, width: 1, spacing: 5 });
    expect(paths).toHaveLength(1);
    expect(paths[0]!.subpaths).toBeGreaterThanOrEqual(10);
    for (const p of paths[0]!.points) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(30 + 1e-9);
  });
});

describe('drawing a mark on', () => {
  it('takes a moment, then the mark is whole', () => {
    expect(drawnFraction(0, false)).toBe(0);
    expect(drawnFraction(DRAW_ON_SECONDS / 2, false)).toBeGreaterThan(0);
    expect(drawnFraction(DRAW_ON_SECONDS / 2, false)).toBeLessThan(1);
    expect(drawnFraction(DRAW_ON_SECONDS, false)).toBe(1);
    expect(DRAW_ON_SECONDS).toBeLessThanOrEqual(0.2);
  });

  it('is skipped under reduced motion: the mark is simply there', () => {
    expect(drawnFraction(0, true)).toBe(1);
  });
});

describe('seeds and wobble', () => {
  it('give smooth, repeatable noise', () => {
    expect(wobble(3, 1.25)).toBe(wobble(3, 1.25));
    expect(Math.abs(wobble(3, 1.25) - wobble(3, 1.26))).toBeLessThan(0.05);
    expect(markSeed(1, 2)).toBe(markSeed(1, 2));
    expect(markSeed(1, 2)).not.toBe(markSeed(2, 1));
  });
});
