import { describe, expect, it } from 'vitest';
import { hitTestReplayRows, replayRows } from './menu';

const viewport = { width: 400, height: 800 };

describe('replayRows', () => {
  it('lays files out as non-overlapping rows, newest run first', () => {
    const rows = replayRows(['100-solo-1', '300-solo-9', '200-solo-4'], viewport);
    expect(rows.map((r) => r.file)).toEqual(['300-solo-9', '200-solo-4', '100-solo-1']);
    expect(rows[1]!.y).toBeGreaterThan(rows[0]!.y + rows[0]!.height); // no overlap
  });

  it('resolves a tap inside a row to that file, and a miss to null', () => {
    const rows = replayRows(['a.jsonl', 'b.jsonl'], viewport);
    const second = rows[1]!;
    expect(hitTestReplayRows(rows, { x: second.x + 5, y: second.y + 5 })).toBe(second.file);
    // A tap in the gap above the first row hits nothing.
    expect(hitTestReplayRows(rows, { x: 200, y: 5 })).toBeNull();
  });
});
