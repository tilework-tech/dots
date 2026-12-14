/**
 * Record an AI-vs-AI match as a replay log for the browser benchmark
 * (run via `npm run bench:record -- [--case mission:castle] [--ticks 5400]`, tsx).
 *
 * Writes `logs/bench-<case>.jsonl`, which the dev server's `?replay` picker plays back
 * through the real render loop (see `bench-browser.ts`). Both sides are `hard` AIs, so
 * the battle is as large as the scenario allows.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { AiController } from '../ai/controller';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, proceduralMatchDefinition, soloMatchDefinition } from '../app/setup';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import type { MatchDefinition, SideId } from '../core/matchdef';
import type { LogEvent } from '../logging/events';
import { LOG_VERSION, MatchLogger, serializeEvents } from '../logging/index';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';

const DT = 1 / 60;
const SEED = 1;

function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}

/** `mission:<id>`, `<mode>:<mapId>` (the ids `npm run bench` prints) or `procedural:<mode>:<seed>`. */
export function benchDefinition(caseId: string): MatchDefinition {
  const [kind, id, seed] = caseId.split(':') as [string, string, string?];
  if (kind === 'procedural') {
    const result = proceduralMatchDefinition(id, Number(seed ?? 1), 'hard');
    if (!result.ok) throw new Error(`${caseId}: ${result.reason}`);
    return result.def;
  }
  if (kind === 'mission') {
    const scenario = getScenario(id);
    if (scenario === undefined) throw new Error(`unknown mission '${id}'`);
    return scenarioMatchDefinition(scenario, SEED, 'hard');
  }
  const result = soloMatchDefinition(kind, SEED, 'hard', undefined, undefined, id);
  if (!result.ok) throw new Error(`${caseId}: ${result.reason}`);
  return result.def;
}

function main(): void {
  const args = process.argv.slice(2);
  const caseId = flagValue(args, '--case') ?? 'mission:castle';
  const maxTicks = Number(flagValue(args, '--ticks') ?? 5400);
  const def = benchDefinition(caseId);
  const { sim } = createMatchSimulation(def);
  const log: LogEvent[] = [];
  const logger = new MatchLogger((e) => log.push(e));
  const session = new LockstepSession({
    localPlayer: 'A',
    onTurnApplied: (t, p, o, g) => logger.order(t, p, o, g),
    onTickAdvanced: (t) => logger.observe(sim, t),
  });
  const runId = `bench-${caseId.replaceAll(':', '-')}`;
  logger.runStart({ runId, mode: 'solo', difficulty: 'hard', localTeam: 'A', version: LOG_VERSION, wallClock: 0, matchDef: def });
  const objectivesFor = objectivesForDef(def);
  const ai: Record<SideId, AiController> = {
    A: new AiController('A', { difficulty: 'hard', objectivesFor, skirmish: def.modeId !== 'mission' }),
    B: new AiController('B', { difficulty: 'hard', objectivesFor, skirmish: def.modeId !== 'mission' }),
  };
  let peak = 0;
  for (let ticks = 0; ticks < maxTicks && sim.getMatchResult() === null; ticks++) {
    const tick = session.currentTick;
    for (const player of LOCKSTEP_PLAYERS) {
      session.receiveTurn({ tick, player, orders: ai[player]!.decideSimulation(sim) });
    }
    if (!session.advanceOne(sim, DT)) break;
    peak = Math.max(peak, sim.dots.length);
  }
  const dir = resolve(process.cwd(), 'logs');
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, `${runId}.jsonl`);
  writeFileSync(path, serializeEvents(log));
  process.stdout.write(`${path}: ${session.currentTick} ticks, peak ${peak} dots, result ${JSON.stringify(sim.getMatchResult())}\n`);
}

if (process.argv[1]?.endsWith('bench-record.ts')) main();
