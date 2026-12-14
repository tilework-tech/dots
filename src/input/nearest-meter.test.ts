import { describe, expect, it } from 'vitest';
import { meterLayout } from './nearest-meter';

describe('nearest-first hold meter', () => {
  it('stands each tick evenly along the bar and fills to the tick the count is on', () => {
    const m = meterLayout({ count: 12, total: 40 });
    expect(m.ticks.map((t) => t.label)).toEqual(['2', '6', '12', '18', '24', 'all']);
    expect(m.ticks.map((t) => t.at)).toEqual([1, 2, 3, 4, 5, 6].map((i) => i / 6));
    expect(m.fill).toBeCloseTo(3 / 6);
    expect(m.ticks.filter((t) => t.current).map((t) => t.label)).toEqual(['12']);
    expect(m.ticks.filter((t) => t.reached).map((t) => t.label)).toEqual(['2', '6', '12']);
  });

  it('fills between ticks in proportion', () => {
    expect(meterLayout({ count: 15, total: 40 }).fill).toBeCloseTo(3.5 / 6);
  });

  it('greys ticks the army cannot reach and runs the fill straight to all', () => {
    const m = meterLayout({ count: 8, total: 10 });
    expect(m.ticks.filter((t) => !t.reachable).map((t) => t.label)).toEqual(['12', '18', '24']);
    expect(m.fill).toBeCloseTo(2 / 6 + (4 / 6) * (2 / 4));
    expect(meterLayout({ count: 10, total: 10 }).ticks.find((t) => t.current)?.label).toBe('all');
    expect(meterLayout({ count: 10, total: 10 }).fill).toBe(1);
  });
});
