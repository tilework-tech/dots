/**
 * Villages prototype: a procedural match with villages travels as mode + seed + village option.
 * Two lockstep peers that each build it play identical games, and a replay whose definition is
 * rebuilt from the seed alone ends in the recorded state — villages taken, companies raised.
 */

import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/index';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, proceduralMatchDefinition } from '../app/setup';
import type { MatchDefinition } from '../core/matchdef';
import type { Simulation } from '../core/simulation';
import type { LogEvent, RunStartEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import { runReplay } from './engine';
import { parseReplay } from './parse';

const DT = 1 / 60;
const TICKS = 60 * 120;

function fingerprint(sim: Simulation): string {
  const norm = (n: number): number => (n === 0 ? 0 : n);
  const dots = [...sim.dots].sort((a, b) => a.id - b.id).map((d) => `${d.id}:${d.side}:${norm(d.pos.x)}:${norm(d.pos.y)}:${d.hp}:${sim.isVillager(d.id) ? 'v' : ''}`).join('|');
  const points = sim.capturePoints.map((p) => `${p.owner ?? '-'}:${norm(p.captureProgress)}`).join('|');
  const villages = sim.villages.map((v) => `${v.owner ?? '-'}:${norm(v.progress)}:${norm(v.untilCompany)}`).join('|');
  return `${dots} ${points} ${villages} ${JSON.stringify(sim.getMatchResult())}`;
}

function build(modeId: string, seed: number): MatchDefinition {
  const built = proceduralMatchDefinition(modeId, seed, 'medium', undefined, 'extra');
  if (!built.ok) throw new Error(built.reason);
  return built.def;
}

function playPeers(modeId: string, seed: number): { a: Simulation; b: Simulation; log: LogEvent[] } {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const defA = build(modeId, seed);
  const a = createMatchSimulation(defA).sim;
  const b = createMatchSimulation(build(modeId, seed)).sim;
  const sessionA = new LockstepSession({ localPlayer: 'A', onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g) });
  const sessionB = new LockstepSession({ localPlayer: 'B' });
  logger.runStart({ runId: 'villages', mode: 'solo', difficulty: 'medium', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: defA });
  const objectivesFor = objectivesForDef(defA);
  const aiA = new AiController('A', { difficulty: 'medium', objectivesFor, skirmish: true });
  const aiB = new AiController('B', { difficulty: 'medium', objectivesFor, skirmish: true, villagePlan: 'raider' });
  for (let t = 0; t < TICKS && a.getMatchResult() === null; t++) {
    const tick = sessionA.currentTick;
    const turns = { A: aiA.decideSimulation(a), B: aiB.decideSimulation(b) };
    for (const player of LOCKSTEP_PLAYERS) {
      const turn = { tick, player, orders: turns[player as 'A' | 'B'] };
      sessionA.receiveTurn(turn);
      sessionB.receiveTurn(turn);
    }
    sessionA.advanceOne(a, DT);
    sessionB.advanceOne(b, DT);
  }
  return { a, b, log };
}

describe.each(['koth', 'linear-cp'])('a procedural %s match with villages', (modeId) => {
  it('takes villages and raises companies, identically on two peers built from the seed', () => {
    const { a, b } = playPeers(modeId, 7);
    expect(a.villages.some((v) => v.owner !== null)).toBe(true);
    expect(a.getVillagersRaised('A') + a.getVillagersRaised('B')).toBeGreaterThan(0);
    expect(fingerprint(b)).toBe(fingerprint(a));
  }, 120000);

  it('replays to the recorded end from the seed and orders alone', () => {
    const { a, log } = playPeers(modeId, 7);
    const replay = parseReplay(serializeEvents(log));
    const header = replay.header as RunStartEvent;
    const rebuilt = build(header.matchDef.modeId, header.matchDef.seed);
    expect(JSON.stringify(rebuilt)).toBe(JSON.stringify(header.matchDef));
    const { sim } = runReplay({ ...replay, header: { ...header, matchDef: rebuilt } }, { maxTicks: TICKS });
    expect(fingerprint(sim)).toBe(fingerprint(a));
  }, 120000);
});
