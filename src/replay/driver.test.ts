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
import { ReplayDriver } from './driver';

const DT = 1 / 60;
const SEED = 7;
const CONFIG: Tuning = {
  reinforcementPool: 16,
  respawnDelay: 3,
  captureRate: 0.15,
  timeLimit: 600,
  armySize: 12,
  startSpacing: 2.2,
};

function recordLog(ticks: number): LogEvent[] {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const { sim } = createMatchSimulation(linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }));
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: (t) => logger.observe(sim, t),
  });
  logger.runStart({ runId: 'r', mode: 'solo', difficulty: 'hard', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }) });
  const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
  driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [{ x: 40, y: 0 }] });
  for (let t = 0; t < ticks; t++) driver.runFrame(sim, DT, 1);
  return log;
}

describe('ReplayDriver', () => {
  it('feeds every recorded order back and stops at the log’s end (both-teams playback)', () => {
    const replay = parseReplay(serializeEvents(recordLog(600)));
    const recordedOrders = replay.events.filter((e) => e.type === 'order').length;
    expect(recordedOrders).toBeGreaterThan(0); // non-vacuous

    let applied = 0;
    const session = new LockstepSession({ localPlayer: 'A', onTurnApplied: () => (applied += 1) });
    const { sim } = createMatchSimulation(linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }));
    const driver = new ReplayDriver(session, replay);

    let advanced = 0;
    for (let f = 0; f < 2000; f++) {
      const n = driver.runFrame(sim, DT, 30);
      if (n === 0) break;
      advanced += n;
    }

    expect(advanced).toBeGreaterThan(0);
    expect(applied).toBe(recordedOrders); // every recorded order was replayed
    expect(driver.runFrame(sim, DT, 30)).toBe(0); // stays stopped past the log's end
  });

  it('drives the live AI side in vs-mode', () => {
    const replay = parseReplay(serializeEvents(recordLog(300)));
    let applied = 0;
    const session = new LockstepSession({ localPlayer: 'A', onTurnApplied: () => (applied += 1) });
    const { sim } = createMatchSimulation(linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }));
    const driver = new ReplayDriver(session, replay, { vs: { aiTeam: 'B', difficulty: 'hard' } });

    let advanced = 0;
    for (let f = 0; f < 2000; f++) {
      const n = driver.runFrame(sim, DT, 30);
      if (n === 0) break;
      advanced += n;
    }

    expect(advanced).toBeGreaterThan(0);
    expect(applied).toBeGreaterThan(0); // the live B AI issued orders that were applied
  });
});
