/**
 * The headless AI-vs-AI arena. Two live `AiController`s at chosen tiers play a full
 * match over a `LockstepSession` on a generated map — the evaluation loop for tuning
 * the brain without a human present ("does hard beat easy? does hard-vs-hard stall or
 * bleed?"). Deterministic: the same seed and tiers reproduce bit-for-bit. DOM-free.
 *
 * Both controllers' turns are recorded for the current tick, so the arena skips the
 * input delay a solo match applies to the human's orders — it is a benchmark, not a
 * replay of what a browser session would produce.
 */

import type { Simulation } from '../core/simulation';
import type { SideId } from '../core/matchdef';
import type { MatchDefinition } from '../core/matchdef';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';
import { AiController } from '../ai/controller';
import type { Difficulty } from '../ai/difficulty';
import type { AiDecisionTrace } from '../ai/log';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';

const DT = 1 / 60;

export interface ArenaOptions {
  /** The match definition to build the sim from (its seed picks the map). */
  def: MatchDefinition;
  /** The tier each team plays at. */
  tiers: Record<SideId, Difficulty>;
  /** Tick budget; the run also stops when the match resolves. */
  maxTicks: number;
  /** Optional sink for both controllers' decision traces. */
  onDecision?: (trace: AiDecisionTrace) => void;
  /** Optional per-tick observer (after the tick has advanced). */
  onTick?: (sim: Simulation, tick: number) => void;
}

export interface ArenaResult {
  sim: Simulation;
  ticks: number;
}

/** Run an AI-vs-AI match to resolution or `maxTicks`, returning the final sim. */
export function runArena(options: ArenaOptions): ArenaResult {
  const { sim } = createMatchSimulation(options.def);
  const session = new LockstepSession({ localPlayer: 'A' });
  const objectivesFor = options.def.map === undefined ? undefined : objectivesForDef(options.def);
  const skirmish = options.def.modeId !== 'mission';
  const ai: Record<SideId, AiController> = {
    A: new AiController('A', { difficulty: options.tiers.A, objectivesFor, skirmish, onDecision: options.onDecision }),
    B: new AiController('B', { difficulty: options.tiers.B, objectivesFor, skirmish, onDecision: options.onDecision }),
  };

  let ticks = 0;
  while (ticks < options.maxTicks && sim.getMatchResult() === null) {
    const tick = session.currentTick;
    for (const player of LOCKSTEP_PLAYERS) {
      session.receiveTurn({ tick, player, orders: ai[player]!.decideSimulation(sim) });
    }
    if (!session.advanceOne(sim, DT)) break;
    ticks += 1;
    options.onTick?.(sim, tick);
  }
  return { sim, ticks };
}
