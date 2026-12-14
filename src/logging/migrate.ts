/**
 * Run-header format migration. The `run_start` header used to store a flat `seed`
 * plus a six-number `config` record; from log v2 it stores the full serialized
 * `MatchDefinition` ({@link RunStartEvent}). `migrateRunStart` is the one seam that
 * upgrades an old header to the current shape, so every reader downstream only ever
 * handles the current format. It is a pure function — no wall clock, no I/O — and
 * is applied once, at parse time (see `parseReplay`).
 *
 * A header that already carries `matchDef` passes through unchanged; a legacy
 * header (no `matchDef`) is lifted into a `linear-cp` `MatchDefinition` built from
 * its `seed` and `config` numbers, reproducing the exact definition today's game
 * would build for those knobs, so the 34 recorded `logs/*.jsonl` still replay.
 */

import { LOG_VERSION } from './events';
import type { LegacyRunStartEvent, RunStartEvent } from './events';
import { linearCpMatchDefinition } from '../core/matchdef';

/** Whether a parsed header already carries a `MatchDefinition` (log v2+). */
function hasMatchDef(header: RunStartEvent | LegacyRunStartEvent): header is RunStartEvent {
  return 'matchDef' in header && (header as RunStartEvent).matchDef !== undefined;
}

/**
 * Upgrade a parsed run header to the current shape. Idempotent on a v2 header
 * (returns it unchanged); on a legacy header, wraps its `seed` + `config` in a
 * `linear-cp` `MatchDefinition` (with the historical per-field tuning fallbacks for
 * older/partial logs) and stamps the current `version`.
 */
export function migrateRunStart(header: RunStartEvent | LegacyRunStartEvent): RunStartEvent {
  if (hasMatchDef(header)) return header;

  const c = header.config as Record<string, number> | undefined;
  if (c === undefined) {
    throw new Error('unrecognized run_start header: neither a matchDef nor a legacy config');
  }
  return {
    type: 'run_start',
    runId: header.runId,
    mode: header.mode,
    difficulty: header.difficulty,
    localTeam: header.localTeam,
    version: LOG_VERSION,
    wallClock: header.wallClock,
    matchDef: linearCpMatchDefinition({
      seed: header.seed,
      tuning: {
        reinforcementPool: c.reinforcementPool ?? 0,
        respawnDelay: c.respawnDelay ?? 0,
        captureRate: c.captureRate ?? 0.1,
        timeLimit: c.timeLimit ?? Infinity,
        armySize: c.armySize ?? 0,
        startSpacing: c.startSpacing ?? 2.2,
      },
    }),
  };
}
