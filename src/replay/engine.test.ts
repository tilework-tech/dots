import { describe, expect, it } from 'vitest';
import { capturePointsOf } from '../core/map';
import { Simulation } from '../core/simulation';
import type { Tuning } from '../core/matchdef';
import { linearCpMatchDefinition } from '../core/matchdef';
import { LockstepSession } from '../net/lockstep';
import { AiController, SinglePlayerDriver } from '../ai/index';
import type { MoveOrder } from '../input/order';
import type { LogEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { createMatchSimulation } from '../app/match';
import { soloMatchDefinition, withVillages } from '../app/setup';
import { parseReplay } from './parse';
import { matchDefFromHeader, runReplay } from './engine';

const DT = 1 / 60;
const CONFIG: Tuning = {
  reinforcementPool: 16,
  respawnDelay: 3,
  captureRate: 0.15,
  timeLimit: 600,
  armySize: 12,
  startSpacing: 2.2,
};
const SEED = 7;

/** Run a real headless single-player match, capturing its JSONL log. */
function recordMatch(ticks: number, humanOrders: MoveOrder[]): { sim: Simulation; log: LogEvent[] } {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const { sim } = createMatchSimulation(linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }));
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: (t) => logger.observe(sim, t),
  });
  logger.runStart({
    runId: 'rec',
    mode: 'solo',
    difficulty: 'hard',
    localTeam: 'A',
    version: LOG_VERSION,
    wallClock: 0,
    matchDef: linearCpMatchDefinition({ seed: SEED, tuning: CONFIG }),
  });
  const driver = new SinglePlayerDriver(session, new AiController('B', { difficulty: 'hard' }));
  for (const order of humanOrders) driver.queueOrder(order);
  for (let t = 0; t < ticks; t++) driver.runFrame(sim, DT, 1);
  return { sim, log };
}

/** The public state that a faithful replay must reproduce exactly. */
function stateOf(sim: Simulation) {
  return {
    dots: [...sim.dots]
      .sort((a, b) => a.id - b.id)
      .map((d) => ({ id: d.id, x: d.pos.x, y: d.pos.y, hp: d.hp })),
    points: sim.capturePoints.map((p) => ({
      owner: p.owner,
      capturingSide: p.capturingSide,
      progress: p.captureProgress,
    })),
    pools: { A: sim.getPool('A'), B: sim.getPool('B') },
    result: sim.getMatchResult(),
  };
}

describe('replay round trip (the log is the replay)', () => {
  it('re-runs a logged match from its own log to a bit-identical final state', () => {
    const TICKS = 900;
    const { sim, log } = recordMatch(TICKS, [{ owner: 'A', selection: { kind: 'all' }, path: [{ x: 40, y: 0 }] }]);

    const replay = parseReplay(serializeEvents(log));
    const { sim: replayed } = runReplay(replay, { maxTicks: TICKS });

    expect(stateOf(replayed)).toEqual(stateOf(sim));
  });

  it('logs two identical runs byte-for-byte (wall clock aside)', () => {
    const a = recordMatch(300, []);
    const b = recordMatch(300, []);
    expect(serializeEvents(a.log)).toBe(serializeEvents(b.log));
  });
});

describe('a match with no time limit', () => {
  it('replays with no time limit: the log keeps it unlimited rather than ending at zero', () => {
    const logger: LogEvent[] = [];
    new MatchLogger((e) => logger.push(e)).runStart({
      runId: 'unlimited',
      mode: 'solo',
      difficulty: 'easy',
      localTeam: 'A',
      version: LOG_VERSION,
      wallClock: 0,
      matchDef: linearCpMatchDefinition({ seed: SEED, tuning: { ...CONFIG, timeLimit: Infinity } }),
    });

    const { header } = parseReplay(serializeEvents(logger));

    expect(matchDefFromHeader(header).tuning.timeLimit).toBe(Infinity);
  });
});

describe('replay vs-mode', () => {
  it('plays a live AI against the recorded side and emits a well-formed fresh log', () => {
    const { log } = recordMatch(600, [{ owner: 'A', selection: { kind: 'all' }, path: [{ x: 40, y: 0 }] }]);
    const replay = parseReplay(serializeEvents(log));

    const fresh: LogEvent[] = [];
    const { ticks } = runReplay(replay, {
      vs: { aiTeam: 'B', difficulty: 'hard' },
      maxTicks: 600,
      onEvent: (e) => fresh.push(e),
    });

    expect(ticks).toBeGreaterThan(0);
    expect(fresh[0]!.type).toBe('run_start');
    expect(fresh.some((e) => e.type === 'order')).toBe(true); // the live AI issued orders
  });
});

it.each([
  { rule: { perPointPerTick: 1, target: 10_800 }, rate: 60 },
  { rule: { perPointPerTick: 100, unitsPerScore: 120, target: 10_000 }, rate: 50 },
])('replays a saved hill at $rate points a second', ({ rule, rate }) => {
  const built = soloMatchDefinition('koth', 4, 'medium');
  if (!built.ok) throw new Error(built.reason);
  const matchDef = built.def;
  capturePointsOf(matchDef.map!)[0]!.owner = 'A';
  matchDef.ruleset!.scoring = { ...rule, pauseWhenContested: true };
  const replay = parseReplay(serializeEvents([{
    type: 'run_start', runId: 'old-hill', mode: 'solo', difficulty: 'medium',
    localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef,
  }]));
  const { sim } = runReplay(replay, { maxTicks: 60 });
  const status = sim.getMatchStatus();
  expect(status.scores).toContainEqual({ side: 'A', score: rate });
  expect(status.scoring?.target).toBe(rule.target);
});

it('replays the original point and village clocks saved in an older match', () => {
  const built = soloMatchDefinition('koth', 4, 'medium');
  if (!built.ok) throw new Error(built.reason);
  const matchDef = withVillages(built.def, 'extra');
  matchDef.tuning.captureRate = 0.15;
  matchDef.tuning.captureCrowd = 6;
  matchDef.tuning.villages!.captureSeconds = 9;
  const replay = parseReplay(serializeEvents([{
    type: 'run_start', runId: 'old', mode: 'solo', difficulty: 'medium',
    localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef,
  }]));
  const { sim } = runReplay(replay, { maxTicks: 0 });
  const hill = sim.capturePoints[0]!;
  const village = sim.villages[0]!;
  const troops = sim.dots.filter((d) => d.side === 'A');
  for (const [i, dot] of troops.slice(0, 12).entries()) {
    const pos = i < 6 ? hill.pos : village.site.pos;
    dot.pos = { x: pos.x + (i % 3) * 2 - 2, y: pos.y + Math.floor((i % 6) / 3) * 2 - 1 };
  }
  for (let t = 0; t < 66; t++) sim.step(DT);
  expect(hill.owner).toBeNull();
  sim.step(DT);
  expect(hill.owner).toBe('A');
  for (let t = 67; t < 539; t++) sim.step(DT);
  expect(village.owner).toBeNull();
  sim.step(DT);
  sim.step(DT);
  expect(village.owner).toBe('A');
});

it('replays the same transfer of both armies when a new Attack/Defend round expires', () => {
  const built = soloMatchDefinition('attack-defend', 7, 'medium');
  if (!built.ok) throw new Error(built.reason);
  const matchDef = built.def;
  const assault = matchDef.ruleset!.assault!;
  assault.setupTicks = 1;
  assault.roundTicks = 2;
  const replay = parseReplay(serializeEvents([{
    type: 'run_start', runId: 'course', mode: 'solo', difficulty: 'medium',
    localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef,
  }]));
  const { sim: before } = runReplay(replay, { maxTicks: 0 });
  const { sim: after } = runReplay(replay, { maxTicks: 3 });
  expect(after.getMatchStatus().assault?.attacker).toBe('B');
  expect(after.getSpawn('A')).toEqual(before.getSpawn('B'));
  expect(after.getSpawn('B')).toEqual(before.getSpawn('A'));
});
