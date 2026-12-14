/**
 * Headless performance benchmark (run via `npm run bench -- [flags]`, tsx).
 *
 *   npm run bench                                  # every mission + skirmish map, 3600 ticks each
 *   npm run bench -- --only castle,koth            # cases whose id contains one of these
 *   npm run bench -- --only procedural             # the generated maps (seed 3) only
 *   npm run bench -- --ticks 1800 --json out.json  # shorter runs, machine-readable copy
 *
 * Every case is played AI-vs-AI (hard on both sides) over the same lockstep rails the
 * app uses, so the AI's own planning cost is measured alongside `Simulation.step`. Each
 * row ends with a fingerprint of the final board: a performance change must leave every
 * fingerprint unchanged, which is the quick determinism check to pair with the goldens.
 */

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { AiController } from '../ai/controller';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef, proceduralMatchDefinition, soloMatchDefinition } from '../app/setup';
import { getScenario, listScenarios } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import { AUTHORED_MODES, listAuthoredMaps } from '../core/authored-maps';
import type { MatchDefinition, SideId } from '../core/matchdef';
import type { Simulation } from '../core/simulation';
import { LockstepSession, LOCKSTEP_PLAYERS } from '../net/lockstep';

const DT = 1 / 60;
const SEED = 1;
const PROCEDURAL_SEED = 3;

interface BenchCase {
  id: string;
  def: MatchDefinition;
}

interface BenchRow {
  id: string;
  ticks: number;
  peakDots: number;
  simMsPerTick: number;
  aiMsPerTick: number;
  worstTickMs: number;
  worstTick: number;
  p99TickMs: number;
  ticksPerSec: number;
  fingerprint: string;
}

function cases(): BenchCase[] {
  const out: BenchCase[] = [];
  for (const { id } of listScenarios()) {
    out.push({ id: `mission:${id}`, def: scenarioMatchDefinition(getScenario(id)!, SEED, 'hard') });
  }
  for (const mode of AUTHORED_MODES) {
    for (const map of listAuthoredMaps(mode)) {
      const result = soloMatchDefinition(mode, SEED, 'hard', undefined, undefined, map.id);
      if (!result.ok) throw new Error(`${mode}/${map.id}: ${result.reason}`);
      out.push({ id: `${mode}:${map.id}`, def: result.def });
    }
    // The generated "Random map" for the mode, as `?procedural=<mode>&seed=<n>` plays it.
    const procedural = proceduralMatchDefinition(mode, PROCEDURAL_SEED, 'hard');
    if (procedural.ok) out.push({ id: `procedural:${mode}:${PROCEDURAL_SEED}`, def: procedural.def });
  }
  return out;
}

/** A lossless digest of the board: every dot (by id) plus capture state, pools and result. */
function fingerprint(sim: Simulation, ticks: number): string {
  const norm = (n: number): number => (n === 0 ? 0 : n);
  const dots = [...sim.dots]
    .sort((a, b) => a.id - b.id)
    .map((d) => `${d.id}:${d.side}:${norm(d.pos.x)}:${norm(d.pos.y)}:${norm(d.vel.x)}:${norm(d.vel.y)}:${d.hp}`)
    .join('|');
  const points = sim.capturePoints.map((p) => `${p.owner ?? '-'}:${p.capturingSide ?? '-'}:${norm(p.captureProgress)}`).join('|');
  const pools = sim.getSides().map((s) => `${s}=${sim.getPool(s)}`).join(',');
  const result = sim.getMatchResult();
  const res = result === null ? 'none' : `${result.winner ?? 'draw'}:${result.reason}`;
  const text = `t=${ticks} e=${sim.getElapsed()} ${pools} ${res} ${dots} ${points}`;
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function run(c: BenchCase, maxTicks: number): BenchRow {
  const { sim } = createMatchSimulation(c.def);
  const session = new LockstepSession({ localPlayer: 'A' });
  const objectivesFor = objectivesForDef(c.def);
  const ai: Record<SideId, AiController> = {
    A: new AiController('A', { difficulty: 'hard', objectivesFor, skirmish: c.def.modeId !== 'mission' }),
    B: new AiController('B', { difficulty: 'hard', objectivesFor, skirmish: c.def.modeId !== 'mission' }),
  };
  let simMs = 0;
  let aiMs = 0;
  let worst = 0;
  let worstTick = 0;
  const perTick: number[] = [];
  let peak = sim.dots.length;
  let ticks = 0;
  while (ticks < maxTicks && sim.getMatchResult() === null) {
    const tick = session.currentTick;
    const t0 = performance.now();
    for (const player of LOCKSTEP_PLAYERS) {
      session.receiveTurn({ tick, player, orders: ai[player]!.decideSimulation(sim) });
    }
    const t1 = performance.now();
    if (!session.advanceOne(sim, DT)) break;
    const t2 = performance.now();
    aiMs += t1 - t0;
    simMs += t2 - t1;
    if (t2 - t0 > worst) {
      worst = t2 - t0;
      worstTick = tick;
    }
    perTick.push(t2 - t0);
    peak = Math.max(peak, sim.dots.length);
    ticks += 1;
  }
  const total = simMs + aiMs;
  perTick.sort((a, b) => a - b);
  return {
    id: c.id,
    ticks,
    peakDots: peak,
    simMsPerTick: simMs / ticks,
    aiMsPerTick: aiMs / ticks,
    worstTickMs: worst,
    worstTick,
    p99TickMs: perTick[Math.floor(perTick.length * 0.99)] ?? 0,
    ticksPerSec: (ticks * 1000) / total,
    fingerprint: fingerprint(sim, ticks),
  };
}

function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}

function main(): void {
  const args = process.argv.slice(2);
  const maxTicks = Number(flagValue(args, '--ticks') ?? 3600);
  const only = flagValue(args, '--only')?.split(',') ?? null;
  const jsonPath = flagValue(args, '--json');
  const selected = cases().filter((c) => only === null || only.some((o) => c.id.includes(o)));

  const rows: BenchRow[] = [];
  const pad = (s: string, n: number) => s.padEnd(n);
  const num = (x: number, d: number, n: number) => x.toFixed(d).padStart(n);
  process.stdout.write(`${pad('case', 34)}${'ticks'.padStart(6)}${'dots'.padStart(6)}${'sim ms'.padStart(9)}${'ai ms'.padStart(9)}${'p99'.padStart(8)}${'worst'.padStart(9)}${'@tick'.padStart(7)}${'tick/s'.padStart(9)}  fingerprint\n`);
  for (const c of selected) {
    const r = run(c, maxTicks);
    rows.push(r);
    process.stdout.write(
      `${pad(r.id, 34)}${String(r.ticks).padStart(6)}${String(r.peakDots).padStart(6)}${num(r.simMsPerTick, 3, 9)}${num(r.aiMsPerTick, 3, 9)}${num(r.p99TickMs, 2, 8)}${num(r.worstTickMs, 1, 9)}${String(r.worstTick).padStart(7)}${num(r.ticksPerSec, 0, 9)}  ${r.fingerprint}\n`,
    );
  }
  const simTotal = rows.reduce((s, r) => s + r.simMsPerTick * r.ticks, 0);
  const aiTotal = rows.reduce((s, r) => s + r.aiMsPerTick * r.ticks, 0);
  process.stdout.write(`total: sim ${simTotal.toFixed(0)} ms, ai ${aiTotal.toFixed(0)} ms over ${rows.reduce((s, r) => s + r.ticks, 0)} ticks\n`);
  if (jsonPath !== null) writeFileSync(jsonPath, JSON.stringify(rows, null, 2) + '\n');
}

main();
