/**
 * A procedural map travels as its seed: two peers that each build the match from the same
 * mode and seed play bit-identical lockstep games, and a replay rebuilt from the seed alone
 * (ignoring the map snapshotted in the log header) ends in the recorded state.
 */

import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/index';
import { createMatchSimulation } from '../app/match';
import { proceduralMatchDefinition, objectivesForDef } from '../app/setup';
import type { MatchDefinition } from '../core/matchdef';
import type { Simulation } from '../core/simulation';
import type { LogEvent, RunStartEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import { runReplay } from './engine';
import { parseReplay } from './parse';

const DT = 1 / 60;
const TICKS = 1500;
/** Long enough for satellites to change hands and replacements to march in by a satellite's road. */
const SATELLITE_TICKS = 4800;
const ticksFor = (modeId: string): number => (modeId === 'koth-satellites' ? SATELLITE_TICKS : TICKS);

function fingerprint(sim: Simulation): string {
  const norm = (n: number): number => (n === 0 ? 0 : n);
  const dots = [...sim.dots].sort((a, b) => a.id - b.id).map((d) => `${d.id}:${d.side}:${norm(d.pos.x)}:${norm(d.pos.y)}:${d.hp}`).join('|');
  const points = sim.capturePoints.map((p) => `${p.owner ?? '-'}:${norm(p.captureProgress)}`).join('|');
  const carts = sim.payloads.map((p) => p.progress).join('|');
  return `${dots} ${points} ${carts} ${JSON.stringify(sim.getMatchResult())}`;
}

function build(modeId: string, seed: number): MatchDefinition {
  const built = proceduralMatchDefinition(modeId, seed, 'hard');
  if (!built.ok) throw new Error(built.reason);
  return built.def;
}

/** Two peers, each with its own definition built from the seed; each AI's orders cross to the other peer. */
function playPeers(modeId: string, seed: number): { a: Simulation; b: Simulation; log: LogEvent[] } {
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const defA = build(modeId, seed);
  const defB = build(modeId, seed);
  const a = createMatchSimulation(defA).sim;
  const b = createMatchSimulation(defB).sim;
  const sessionA = new LockstepSession({ localPlayer: 'A', onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g) });
  const sessionB = new LockstepSession({ localPlayer: 'B' });
  logger.runStart({ runId: 'procedural', mode: 'solo', difficulty: 'hard', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: defA });
  const objectivesFor = objectivesForDef(defA);
  const aiA = new AiController('A', { difficulty: 'hard', objectivesFor, skirmish: true });
  const aiB = new AiController('B', { difficulty: 'hard', objectivesFor, skirmish: true });
  for (let t = 0; t < ticksFor(modeId) && a.getMatchResult() === null; t++) {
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

describe.each(['koth', 'koth-satellites', 'escort', 'ctf'])('a procedural %s match', (modeId) => {
  it('plays identically on two peers that each built it from the seed', () => {
    const { a, b } = playPeers(modeId, 31);
    expect(fingerprint(b)).toBe(fingerprint(a));
    if (modeId === 'koth-satellites') expect(a.capturePoints.filter((p) => p.id !== 'hill' && p.owner !== null).length).toBeGreaterThan(0);
  }, 60000);

  it('replays to the recorded end from the seed alone', () => {
    const { a, log } = playPeers(modeId, 31);
    const replay = parseReplay(serializeEvents(log));
    // Throw away the snapshotted map: rebuild the definition from mode and seed only.
    const header = replay.header as RunStartEvent;
    const rebuilt = build(header.matchDef.modeId, header.matchDef.seed);
    expect(JSON.stringify(rebuilt.map)).toBe(JSON.stringify(header.matchDef.map));
    const { sim } = runReplay({ ...replay, header: { ...header, matchDef: rebuilt } }, { maxTicks: ticksFor(modeId) });
    expect(fingerprint(sim)).toBe(fingerprint(a));
  }, 60000);
});
