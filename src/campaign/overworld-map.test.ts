import { describe, expect, it } from 'vitest';
import { OVERWORLD } from './overworld';
import { OVERWORLD_LABELS, labelBox } from './overworld-map';

describe('labels on the overworld', () => {
  it('name every place exactly once', () => {
    const places = [...new Set(OVERWORLD.map((n) => n.place))].sort();
    const named = OVERWORLD_LABELS.filter((l) => l.kind === 'place').map((l) => l.text).sort();
    expect(named).toEqual(places);
  });

  it('measure a name from where it is anchored, standing on its baseline', () => {
    const at = { text: 'Kingsgate', x: 500, y: 300, kind: 'place' as const };
    const start = labelBox({ ...at, anchor: 'start' });
    const middle = labelBox({ ...at, anchor: 'middle' });
    const end = labelBox({ ...at, anchor: 'end' });
    expect(start.left).toBeCloseTo(500, -1);
    expect(end.right).toBeCloseTo(500, -1);
    expect((middle.left + middle.right) / 2).toBeCloseTo(500, 0);
    expect(start.top).toBeLessThan(300 - 10);
    expect(start.bottom).toBeGreaterThanOrEqual(300);
  });
});
