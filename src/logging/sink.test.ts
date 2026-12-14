import { describe, expect, it } from 'vitest';
import type { LogEvent } from './events';
import {
  listLogFiles,
  logFileName,
  parseLogText,
  sanitizeRunId,
  serializeEvents,
} from './sink';

const sampleEvents: LogEvent[] = [
  { type: 'pool', tick: 3, team: 'A', remaining: 4 },
  { type: 'death', tick: 3, id: 7, team: 'B', x: 1.5, y: -2 },
];

describe('sanitizeRunId', () => {
  it('accepts a well-formed run id built from epoch, mode, and seed', () => {
    expect(sanitizeRunId('1700000000000-solo-123')).toBe('1700000000000-solo-123');
  });

  it('rejects hostile run ids that could escape the logs directory', () => {
    expect(sanitizeRunId('../evil')).toBeNull();
    expect(sanitizeRunId('a/b')).toBeNull();
    expect(sanitizeRunId('..')).toBeNull();
    expect(sanitizeRunId('has space')).toBeNull();
    expect(sanitizeRunId('UPPER')).toBeNull();
    expect(sanitizeRunId('')).toBeNull();
  });
});

describe('logFileName', () => {
  it('builds a .jsonl filename for a valid run id', () => {
    expect(logFileName('1700000000000-solo-123')).toBe('1700000000000-solo-123.jsonl');
  });

  it('returns null for a hostile run id rather than a traversal path', () => {
    expect(logFileName('../evil')).toBeNull();
  });
});

describe('serializeEvents', () => {
  it('writes one JSON event per line, newline-terminated, parseable back to the events', () => {
    const text = serializeEvents(sampleEvents);

    expect(text.endsWith('\n')).toBe(true);
    const lines = text.split('\n').filter((l) => l.length > 0);
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => JSON.parse(l))).toEqual(sampleEvents);
  });
});

describe('parseLogText', () => {
  it('skips a truncated final line from a crash mid-write', () => {
    const text = serializeEvents(sampleEvents) + '{"type":"pool","tick":9,"te';
    expect(parseLogText(text)).toEqual(sampleEvents);
  });
});

describe('listLogFiles', () => {
  it('keeps only .jsonl files, dropping everything else', () => {
    expect(
      listLogFiles(['a.jsonl', 'b.txt', 'c.jsonl', '.gitignore', 'd.jsonl.bak']),
    ).toEqual(['a.jsonl', 'c.jsonl']);
  });
});
