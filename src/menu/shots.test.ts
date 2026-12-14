import { describe, expect, it } from 'vitest';
import { FULL_SHOT, HOME_SHOT, SHEET, breathe, fitShot, insetAt, sheetLevel, shotAt } from './shots';
import type { Shot } from './shots';

function expectShot(actual: Shot, expected: Shot): void {
  expect(actual.x).toBeCloseTo(expected.x, 6);
  expect(actual.y).toBeCloseTo(expected.y, 6);
  expect(actual.width).toBeCloseTo(expected.width, 6);
}

describe('table camera shots', () => {
  it('home and full frames show the whole map sheet', () => {
    for (const shot of [HOME_SHOT, FULL_SHOT]) {
      expect(shot.width).toBeGreaterThanOrEqual(SHEET.width);
      expect(Math.abs(shot.x - SHEET.width / 2)).toBeLessThan(SHEET.width * 0.1);
      expect(Math.abs(shot.y - SHEET.height / 2)).toBeLessThan(SHEET.height * 0.1);
    }
  });

  it.each([[780, 360, 0.05], [915, 412, 0.05], [412, 915, 0.07], [1440, 900, 0.07]] as const)(
    'keeps the campaign sheet inside the intro letterbox at %i × %i',
    (width, height, bar) => {
      const { s, ty } = fitShot(FULL_SHOT, width, height, 0);
      expect(ty).toBeGreaterThanOrEqual(height * bar);
      expect(ty + SHEET.height * s).toBeLessThanOrEqual(height * (1 - bar));
    },
  );

  it('a move starts on the first shot and ends on the second', () => {
    const close = { x: 300, y: 200, width: 240 };
    expectShot(shotAt({ from: HOME_SHOT, to: close, start: 1000, duration: 800 }, 1000), HOME_SHOT);
    expectShot(shotAt({ from: HOME_SHOT, to: close, start: 1000, duration: 800 }, 1800), close);
    expectShot(shotAt({ from: HOME_SHOT, to: close, start: 1000, duration: 800 }, 9000), close);
    expectShot(shotAt({ from: HOME_SHOT, to: close, start: 1000, duration: 800 }, 0), HOME_SHOT);
  });

  it('a move eases: slow at both ends, never overshooting', () => {
    const move = { from: { x: 0, y: 0, width: 1000 }, to: { x: 100, y: 0, width: 1000 }, start: 0, duration: 1000 };
    const xs = Array.from({ length: 21 }, (_, i) => shotAt(move, i * 50).x);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < xs.length; i++) expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!);
    expect(xs[1]! - xs[0]!).toBeLessThan(xs[11]! - xs[10]!);
    expect(xs[20]! - xs[19]!).toBeLessThan(xs[11]! - xs[10]!);
    expect(Math.max(...xs)).toBeLessThanOrEqual(100);
  });

  it('a zero-length move is a cut', () => {
    const close = { x: 300, y: 200, width: 240 };
    expectShot(shotAt({ from: HOME_SHOT, to: close, start: 50, duration: 0 }, 50), close);
  });

  it('the breathe drifts the framing by well under one percent, smoothly', () => {
    for (let t = 0; t < 20_000; t += 333) {
      const b = breathe(HOME_SHOT, t);
      expect(Math.abs(b.width / HOME_SHOT.width - 1)).toBeLessThanOrEqual(0.006);
      expect(Math.abs(b.x - HOME_SHOT.x)).toBeLessThan(HOME_SHOT.width * 0.01);
    }
    const widths = new Set<number>();
    for (let t = 0; t < 10_000; t += 16) {
      const a = breathe(HOME_SHOT, t);
      const b = breathe(HOME_SHOT, t + 16);
      widths.add(Math.round(a.width * 1000));
      expect(Math.abs(b.width - a.width)).toBeLessThan(HOME_SHOT.width * 0.0005);
      expect(Math.abs(b.y - a.y)).toBeLessThan(HOME_SHOT.width * 0.0005);
    }
    expect(widths.size).toBeGreaterThan(1);
  });
});

describe('fitting a shot to the screen', () => {
  it('centres the shot in the area right of the inset, showing the shot width across it', () => {
    const shot: Shot = { x: 400, y: 300, width: 500 };
    const { s, tx, ty } = fitShot(shot, 1400, 900, 400);
    expect(tx + shot.x * s).toBeCloseTo(400 + 1000 / 2, 6);
    expect(ty + shot.y * s).toBeCloseTo(900 / 2, 6);
    expect(shot.width * s).toBeCloseTo(1000, 6);
  });

  it('fits the shot\'s sheet-shaped frame to the height when the area is short and wide, still centred', () => {
    const shot: Shot = { x: 300, y: 200, width: 500 };
    const { s, tx, ty } = fitShot(shot, 1300, 300, 300);
    expect(shot.width * (SHEET.height / SHEET.width) * s).toBeCloseTo(300, 6);
    expect(shot.width * s).toBeLessThan(1000);
    expect(tx + shot.x * s).toBeCloseTo(300 + 1000 / 2, 6);
    expect(ty + shot.y * s).toBeCloseTo(150, 6);
  });
});

describe('choosing a sheet copy for the on-screen scale', () => {
  const levels = [3, 1.5, 0.75];
  it('picks the smallest copy that is still at least screen resolution', () => {
    expect(sheetLevel(levels, 1.2)).toBe(1);
    expect(sheetLevel(levels, 0.5)).toBe(2);
    expect(sheetLevel(levels, 1.5)).toBe(1);
  });
  it('uses the full-resolution sheet when the screen needs more than any copy', () => {
    expect(sheetLevel(levels, 5)).toBe(0);
  });
});

describe('a move through a waypoint', () => {
  const from = { x: 200, y: 200, width: 280 };
  const to = { x: 800, y: 420, width: 280 };
  const via = { x: 500, y: 310, width: 900 };

  it('starts and ends on its shots and passes near the waypoint, wider than either end', () => {
    const move = { from, to, via, start: 0, duration: 1000 };
    expectShot(shotAt(move, 0), from);
    expectShot(shotAt(move, 1000), to);
    const samples = Array.from({ length: 101 }, (_, i) => shotAt(move, i * 10));
    const widest = samples.reduce((w, s) => (s.width > w.width ? s : w));
    expect(widest.width).toBeGreaterThanOrEqual(via.width * 0.8);
    expect(Math.hypot(widest.x - via.x, widest.y - via.y)).toBeLessThan(60);
  });

  it('zooms out and back in smoothly: no jump in width between neighbouring frames', () => {
    const move = { from, to, via, start: 0, duration: 1000 };
    const samples = Array.from({ length: 101 }, (_, i) => shotAt(move, i * 10));
    for (let i = 1; i < samples.length; i++) expect(Math.abs(samples[i]!.width - samples[i - 1]!.width)).toBeLessThan(via.width * 0.06);
  });

  it('flies without a stop: the centre keeps moving the whole way', () => {
    const move = { from, to, via, start: 0, duration: 1000 };
    const xs = Array.from({ length: 41 }, (_, i) => shotAt(move, i * 25).x);
    for (let i = 1; i < xs.length - 1; i++) expect(xs[i]!).toBeGreaterThan(xs[i - 1]!);
  });
});

describe('the table inset easing between screens', () => {
  it('slides from one column width to another without a jump, then holds', () => {
    const move = { from: 0, to: 420, start: 100, duration: 1000 };
    expect(insetAt(move, 100)).toBe(0);
    expect(insetAt(move, 1100)).toBe(420);
    expect(insetAt(move, 5000)).toBe(420);
    const xs = Array.from({ length: 101 }, (_, i) => insetAt(move, 100 + i * 10));
    for (let i = 1; i < xs.length; i++) {
      expect(xs[i]!).toBeGreaterThanOrEqual(xs[i - 1]!);
      // No step bigger than 5% of the change in 1% of the time (the ease peaks at 1.5x the average).
      expect(xs[i]! - xs[i - 1]!).toBeLessThan(420 * 0.05);
    }
  });

  it('a zero-length change is a cut', () => {
    expect(insetAt({ from: 0, to: 420, start: 0, duration: 0 }, 0)).toBe(420);
  });
});
