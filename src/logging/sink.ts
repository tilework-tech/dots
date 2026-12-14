/**
 * Pure server-side log helpers, shared by the Vite dev-server middleware (T3).
 * No `node:fs` here — the fs glue lives in the plugin; this module only decides
 * what is safe and how bytes are shaped, so it is unit-testable without a server.
 */

import type { LogEvent } from './events';

/** Run ids are minted as `<epoch>-<mode>-<seed>`: lowercase alphanumerics and dashes. */
const RUN_ID = /^[a-z0-9-]+$/;

/**
 * Validate a client-supplied run id, returning it unchanged when safe or `null`
 * when it could escape the logs directory (`..`, path separators, anything
 * outside `[a-z0-9-]`). The middleware rejects a `null` with a 400.
 */
export function sanitizeRunId(raw: string): string | null {
  if (raw.length === 0 || raw === '..' || !RUN_ID.test(raw)) return null;
  return raw;
}

/** The safe `<runId>.jsonl` filename for a run id, or `null` if the id is hostile. */
export function logFileName(runId: string): string | null {
  const safe = sanitizeRunId(runId);
  return safe === null ? null : `${safe}.jsonl`;
}

/** Serialize events to JSONL: one JSON object per line, newline-terminated. */
export function serializeEvents(events: readonly LogEvent[]): string {
  if (events.length === 0) return '';
  return events.map((e) => JSON.stringify(e)).join('\n') + '\n';
}

/** Parse a JSONL body back into events, skipping a truncated final line. */
export function parseLogText(text: string): LogEvent[] {
  const events: LogEvent[] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    try {
      events.push(JSON.parse(line) as LogEvent);
    } catch {
      // A crash mid-write leaves a partial final line; every prior line is valid,
      // so skip the unparseable remainder rather than failing the whole file.
    }
  }
  return events;
}

/** Whether a filename is a log file (the GET path serves only these). */
export function isLogFile(name: string): boolean {
  return name.endsWith('.jsonl');
}

/** Keep only `.jsonl` files from a directory listing. */
export function listLogFiles(names: readonly string[]): string[] {
  return names.filter(isLogFile);
}
