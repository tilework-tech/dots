/**
 * Node fs glue for the log sink, driven by the Vite dev-server middleware
 * (vite.config.ts). It imports `node:fs`, so it is deliberately kept OUT of the
 * `src/logging` barrel — the browser bundle must never reach it. All the "is this
 * safe / what are the bytes" decisions live in the pure `sink.ts`; this module
 * only touches disk.
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLogFile, listLogFiles, logFileName } from './sink';

/**
 * Append a JSONL batch to `<dir>/<runId>.jsonl`, creating the directory on
 * demand. Returns `false` (writing nothing) when the run id is unsafe.
 */
export function appendLog(dir: string, runId: string, text: string): boolean {
  const file = logFileName(runId);
  if (file === null) return false;
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, file), text);
  return true;
}

/** List the `.jsonl` log files in `dir` (empty when the directory does not exist). */
export function listLogs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return listLogFiles(readdirSync(dir));
}

/**
 * Read one log file's contents, or `null` when the name is not a plain `.jsonl`
 * filename in `dir` (rejects path separators and `..` traversal) or does not exist.
 */
export function readLog(dir: string, file: string): string | null {
  if (!isLogFile(file) || file.includes('/') || file.includes('\\') || file.includes('..')) {
    return null;
  }
  const path = join(dir, file);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}
