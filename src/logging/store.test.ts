import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LogEvent } from './events';
import { serializeEvents } from './sink';
import { appendLog, listLogs, readLog } from './store';

const e1: LogEvent = { type: 'pool', tick: 1, team: 'A', remaining: 4 };
const e2: LogEvent = { type: 'pool', tick: 2, team: 'B', remaining: 3 };

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dots-logs-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('log store (fs glue over the pure sink helpers)', () => {
  it('appends successive batches for a run id to the same file, in order', () => {
    expect(appendLog(dir, 'run-1', serializeEvents([e1]))).toBe(true);
    expect(appendLog(dir, 'run-1', serializeEvents([e2]))).toBe(true);

    const contents = readLog(dir, 'run-1.jsonl')!;
    const lines = contents.split('\n').filter((l) => l.length > 0);
    expect(lines.map((l) => JSON.parse(l))).toEqual([e1, e2]);
  });

  it('refuses a hostile run id and writes nothing', () => {
    expect(appendLog(dir, '../evil', serializeEvents([e1]))).toBe(false);
    expect(existsSync(join(dir, '..', 'evil.jsonl'))).toBe(false);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('lists only .jsonl files in the directory', () => {
    appendLog(dir, 'run-a', serializeEvents([e1]));
    appendLog(dir, 'run-b', serializeEvents([e2]));
    expect(listLogs(dir).sort()).toEqual(['run-a.jsonl', 'run-b.jsonl']);
  });

  it('reads a valid log file but refuses traversal or non-log names', () => {
    appendLog(dir, 'run-a', serializeEvents([e1]));
    expect(readLog(dir, 'run-a.jsonl')).not.toBeNull();
    expect(readLog(dir, '../secret.jsonl')).toBeNull();
    expect(readLog(dir, 'run-a.txt')).toBeNull();
    expect(readLog(dir, 'missing.jsonl')).toBeNull();
  });

  it('returns an empty listing when the directory does not exist yet', () => {
    expect(listLogs(join(dir, 'nope'))).toEqual([]);
  });
});
