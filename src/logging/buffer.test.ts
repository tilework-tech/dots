import { describe, expect, it } from 'vitest';
import { LogBuffer } from './buffer';
import type { LogEvent } from './events';

function pool(tick: number): LogEvent {
  return { type: 'pool', tick, team: 'A', remaining: tick };
}

describe('LogBuffer', () => {
  it('drains pushed events in order and empties itself', () => {
    const buffer = new LogBuffer();
    buffer.push(pool(1));
    buffer.push(pool(2));

    expect(buffer.size).toBe(2);
    expect(buffer.takeBatch()).toEqual([pool(1), pool(2)]);
    expect(buffer.size).toBe(0);
    expect(buffer.takeBatch()).toEqual([]);
  });

  it('splits a large accumulation into capped batches, preserving order', () => {
    // The 64 KiB sendBeacon cap means a big burst (e.g. a full-board snapshot)
    // must go out in bounded chunks rather than one oversized payload.
    const buffer = new LogBuffer();
    for (let i = 0; i < 5; i++) buffer.push(pool(i));

    expect(buffer.takeBatch(2)).toEqual([pool(0), pool(1)]);
    expect(buffer.takeBatch(2)).toEqual([pool(2), pool(3)]);
    expect(buffer.takeBatch(2)).toEqual([pool(4)]);
    expect(buffer.size).toBe(0);
  });
});
