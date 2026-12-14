/**
 * Golden determinism guard for the replay pipeline (Slice L). A fixed-seed
 * linear-cp match is recorded through the real logging pipeline; its final board
 * state is fingerprinted into a stable checksum and pinned against a stored
 * constant, so any determinism drift — float-accumulation reorder, unordered
 * iteration, a wall-clock leak — fails the build. The same checksum must survive a
 * record -> serialize -> parse -> replay round trip (proving the new
 * `MatchDefinition` header round-trips and the log captured everything) and a
 * legacy header (flat seed + config, no `matchDef`) migrated on load (proving old
 * logs still replay bit-for-bit).
 */

import { describe, expect, it } from 'vitest';
import { Simulation } from '../core/simulation';
import type { Tuning } from '../core/matchdef';
import { linearCpMatchDefinition } from '../core/matchdef';
import { LockstepSession } from '../net/lockstep';
import { AiController, SinglePlayerDriver } from '../ai/index';
import type { LogEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { createMatchSimulation } from '../app/match';
import { parseReplay } from './parse';
import { runReplay } from './engine';

const DT = 1 / 60;
const SEED = 7;
const TICKS = 900;
const CONFIG: Tuning = {
  reinforcementPool: 16,
  respawnDelay: 3,
  captureRate: 0.15,
  timeLimit: 600,
  armySize: 12,
  startSpacing: 2.2,
};

/**
 * A stable fingerprint of everything a deterministic replay must reproduce: dots
 * (sorted by id) with raw lossless float coords, capture points, per-side pools,
 * and the match result, plus the tick count. `-0` is normalized so it never causes
 * spurious churn; floats are stringified raw (never rounded) so real drift is caught.
 */
function checksum(sim: Simulation, ticks: number): string {
  const norm = (n: number): number => (n === 0 ? 0 : n);
  const dots = [...sim.dots]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}:${d.side}:${norm(d.pos.x)}:${norm(d.pos.y)}:${d.hp}`)
    .join('|');
  const points = sim.capturePoints
    .map((p) => `${p.owner ?? '-'}:${p.capturingSide ?? '-'}:${norm(p.captureProgress)}`)
    .join('|');
  const result = sim.getMatchResult();
  const res = result === null ? 'none' : `${result.winner ?? 'draw'}:${result.reason}`;
  return `t=${ticks} pools=${sim.getPool('A')},${sim.getPool('B')} res=${res} dots=${dots} pts=${points}`;
}

/** Record a real headless single-player match through the logging pipeline. */
function recordMatch(ticks: number): { sim: Simulation; log: LogEvent[] } {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const def = linearCpMatchDefinition({ seed: SEED, tuning: CONFIG });
  const { sim } = createMatchSimulation(def);
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: (t) => logger.observe(sim, t),
  });
  logger.runStart({
    runId: 'golden',
    mode: 'solo',
    difficulty: 'hard',
    localTeam: 'A',
    version: LOG_VERSION,
    wallClock: 0,
    matchDef: def,
  });
  const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
  driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [{ x: 40, y: 0 }] });
  for (let t = 0; t < ticks; t++) driver.runFrame(sim, DT, 1);
  return { sim, log };
}

// The pinned final-state fingerprint of the seed-7 linear-cp match above. This is a
// whole-pipeline guard: side B is a live `hard` AI, so a deliberate AI-tuning change
// legitimately churns this constant (re-pin it) — but the record->replay and legacy
// migration assertions below pin the header/migration behavior via checksum equality
// independent of this value. Any edit here must be deliberate and reviewed, never an
// accidental `-u` rewrite (a `toBe` literal, not a snapshot, so `vitest -u` won't).
// Re-pinned for the pathing rework (cover-aware formation slots, settling orders, progress watchdog).
// Re-pinned for manoeuvre combat (WS3): real acceleration, drawn-route bends, halted dots that close on a nearby foe, flank and envelopment damage. Re-pinned again for the skirmish opening and pace: a human army waits for its first order, at most six dots count on a point, and held points speed respawns. And again for the AI's pincer: medium and hard split a wave that clearly outweighs its opposition into a pinning half and a flanking half.
const GOLDEN =
  "t=900 pools=16,16 res=none dots=1:A:37.79999999999996:1.2086138020085053e-28:7|2:A:39.99999999999996:1.232765507655199e-28:7|3:A:42.19999999999997:1.2836122288377558e-28:7|4:A:44.39999999999996:1.2836122288377195e-28:7|5:A:35.599999999999966:1.8930715995615683e-28:7|6:A:39.99999999999996:2.200000000000003:7|7:A:42.19999999999996:2.200000000000003:7|8:A:44.39999999999996:2.200000000000003:7|9:A:39.999999999999964:4.400000000000006:7|10:A:37.79999999999996:2.200000000000003:7|11:A:42.19999999999997:4.400000000000006:7|12:A:44.39999999999996:4.400000000000006:7|13:B:85.07281250839952:24.72948622086756:7|14:B:91.32862960522749:13.52167913338296:7|15:B:90.887257304639:25.131724305182207:7|16:B:99.96578120008104:9.454334235092498:7|17:B:83.63795647434215:21.816880441774746:7|18:B:94.51340024181594:12.139544476146137:7|19:B:89.04357207954833:24.168523235224402:7|20:B:98.1015043676026:10.190242070760146:7|21:B:81.6025341566051:24.094782043655506:7|22:B:96.24293879302121:11.098300544777581:7|23:B:87.0774640261556:23.424098857782642:7|24:B:101.96490631064215:9.395183644866712:7 pts=A:-:0|A:B:0.015000000000000001|B:-:0|B:-:0|B:-:0";

describe('golden replay determinism (Slice L)', () => {
  it('pins the seed-7 linear-cp final-state checksum (drift guard)', () => {
    const { sim } = recordMatch(TICKS);
    expect(checksum(sim, TICKS)).toBe(GOLDEN);
  });

  it('reproduces the recorded final state through a record -> serialize -> parse -> replay round trip', () => {
    // The claim here is round-trip fidelity, expressed self-referentially so it holds
    // regardless of what the AI does — only the drift-guard above owns the absolute pin.
    const { sim, log } = recordMatch(TICKS);
    const replay = parseReplay(serializeEvents(log));
    const { sim: replayed } = runReplay(replay, { maxTicks: TICKS });
    expect(checksum(replayed, TICKS)).toBe(checksum(sim, TICKS));
  });

  it('migrates a legacy header (flat seed + config, no matchDef) to the same match a modern header would', () => {
    // The migration's claim is "legacy path === modern path", so compare a legacy-header
    // replay against a fresh modern recording — not the absolute GOLDEN (which would also
    // churn on AI changes unrelated to migration).
    const modern = recordMatch(TICKS);
    const legacyHeader = {
      type: 'run_start',
      runId: 'legacy',
      mode: 'solo',
      seed: SEED,
      difficulty: 'hard',
      localTeam: 'A',
      version: 1,
      wallClock: 0,
      config: { ...CONFIG },
    } as unknown as LogEvent;
    const body = modern.log.filter((e) => e.type !== 'run_start');
    const replay = parseReplay(serializeEvents([legacyHeader, ...body]));
    const { sim: replayed } = runReplay(replay, { maxTicks: TICKS });
    expect(checksum(replayed, TICKS)).toBe(checksum(modern.sim, TICKS));
  });
});
