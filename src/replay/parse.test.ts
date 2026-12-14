import { describe, expect, it } from 'vitest';
import type { LogEvent } from '../logging/events';
import { LOG_VERSION } from '../logging/events';
import { linearCpMatchDefinition } from '../core/matchdef';
import { serializeEvents } from '../logging/sink';
import { lastOrderTick, parseReplay } from './parse';

const header: LogEvent = {
  type: 'run_start',
  runId: 't',
  mode: 'solo',
  difficulty: 'hard',
  localTeam: 'A',
  version: LOG_VERSION,
  wallClock: 0,
  matchDef: linearCpMatchDefinition({ seed: 42 }),
};
const orderA: LogEvent = { type: 'order', tick: 4, player: 'A', selection: { kind: 'all' }, path: [{ x: 1, y: 2 }], grabbed: 3 };
const orderB: LogEvent = { type: 'order', tick: 4, player: 'B', selection: { kind: 'ids', ids: [7] }, path: [{ x: 3, y: 4 }], grabbed: 1 };
const orderA2: LogEvent = { type: 'order', tick: 9, player: 'A', selection: { kind: 'all' }, path: [{ x: 5, y: 6 }], grabbed: 2 };

describe('parseReplay', () => {
  it('reads the header and buckets applied orders by execute tick', () => {
    const replay = parseReplay(serializeEvents([header, orderA, orderB, orderA2]));
    expect(replay.header.matchDef.seed).toBe(42);
    expect(replay.ordersByTick.get(4)).toHaveLength(2);
    expect(replay.ordersByTick.get(9)).toHaveLength(1);
    expect(lastOrderTick(replay)).toBe(9);
  });

  it('tolerates a truncated final line from a crash mid-write', () => {
    const text = serializeEvents([header, orderA]) + '{"type":"order","tick":9,"pla';
    const replay = parseReplay(text);
    expect(replay.ordersByTick.get(4)).toHaveLength(1);
    expect(lastOrderTick(replay)).toBe(4); // the partial order was skipped
  });

  it('throws when the log has no run header', () => {
    expect(() => parseReplay(serializeEvents([orderA]))).toThrow(/run_start/);
  });
});
