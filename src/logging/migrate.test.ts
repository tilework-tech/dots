/**
 * Behavior of the run-header migration seam: a legacy flat `seed + config` header
 * must produce a definition a match can actually be built and run from, with the
 * recorded knobs (and documented fallbacks for partial/older logs), while a header
 * that already carries a `MatchDefinition` is left alone. Every assertion drives the
 * public boundary — build the sim the migrated header describes and observe it —
 * never the migration's internals.
 */

import { describe, expect, it } from 'vitest';
import { LOG_VERSION } from './events';
import type { LegacyRunStartEvent, RunStartEvent } from './events';
import { migrateRunStart } from './migrate';
import { linearCpMatchDefinition } from '../core/matchdef';
import { createMatchSimulation } from '../app/match';

function legacy(config: Record<string, number>): LegacyRunStartEvent {
  return {
    type: 'run_start',
    runId: 'old',
    mode: 'solo',
    seed: 7,
    difficulty: 'hard',
    localTeam: 'A',
    version: 1,
    wallClock: 0,
    config,
  };
}

describe('migrateRunStart', () => {
  it('lifts a legacy flat-config header into a runnable definition carrying the recorded knobs', () => {
    const header = migrateRunStart(
      legacy({
        reinforcementPool: 40,
        respawnDelay: 3,
        captureRate: 0.15,
        timeLimit: 120,
        armySize: 8,
        startSpacing: 2.2,
      }),
    );
    const { sim } = createMatchSimulation(header.matchDef);
    expect(sim.dots.length).toBe(16); // 8 per side, two default sides
    expect(sim.getTimeLimit()).toBe(120);
  });

  it('falls back to safe defaults when a legacy config omits knobs (older/partial logs)', () => {
    const header = migrateRunStart(legacy({}));
    const { sim } = createMatchSimulation(header.matchDef);
    expect(sim.dots.length).toBe(0); // armySize fallback 0 → no army seeded
    expect(sim.getTimeLimit()).toBe(Infinity); // timeLimit fallback
  });

  it('passes a current header through, preserving the match it describes', () => {
    const def = linearCpMatchDefinition({
      seed: 5,
      tuning: {
        reinforcementPool: 40,
        respawnDelay: 3,
        captureRate: 0.15,
        timeLimit: 300,
        armySize: 6,
        startSpacing: 2.2,
      },
    });
    const header: RunStartEvent = {
      type: 'run_start',
      runId: 'v2',
      mode: 'solo',
      difficulty: null,
      localTeam: 'A',
      version: LOG_VERSION,
      wallClock: 0,
      matchDef: def,
    };
    const { sim: migrated } = createMatchSimulation(migrateRunStart(header).matchDef);
    const { sim: original } = createMatchSimulation(def);
    expect(migrated.dots.length).toBe(original.dots.length);
    expect(migrated.getTimeLimit()).toBe(original.getTimeLimit());
  });

  it('throws a clear error on a header that is neither a matchDef nor a legacy config', () => {
    const malformed = { type: 'run_start', runId: 'x', mode: 'solo', difficulty: null, localTeam: 'A', version: 9, wallClock: 0 };
    expect(() => migrateRunStart(malformed as unknown as RunStartEvent)).toThrow(/matchDef|config/);
  });
});
