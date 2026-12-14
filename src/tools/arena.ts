/**
 * Headless AI-vs-AI arena CLI (run via `npm run arena -- [flags]`, tsx).
 *
 *   npm run arena -- --a hard --b easy --seed 7          # one match, result + a status line every 30 s
 *   npm run arena -- --a hard --b hard --seeds 1,2,3     # several seeds, one result line each
 *   npm run arena -- --a hard --b medium --trace         # also print every decision trace
 *
 * Tiers default to hard vs hard; the match config is the app's solo config.
 */

import process from 'node:process';
import { DIFFICULTIES } from '../ai/difficulty';
import type { Difficulty } from '../ai/difficulty';
import { formatDecisionTrace } from '../ai/log';
import { DEFAULT_TUNING, linearCpMatchDefinition, twoSideParticipants } from '../core/index';
import type { SideId } from '../core/matchdef';
import { runArena } from '../replay/arena';

const DT = 1 / 60;
/** Just past the buzzer (the sim's clock sums `dt`, so `timeLimit / dt` steps land a hair short of it). */
const MAX_TICKS = Math.ceil(DEFAULT_TUNING.timeLimit / DT) + 60;
const STATUS_EVERY_TICKS = 30 * 60;

function usage(message: string): never {
  process.stderr.write(`${message}\nusage: npm run arena -- [--a <tier>] [--b <tier>] [--seed <n> | --seeds <n,n,...>] [--trace]\n`);
  process.exit(1);
}

function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}

function tierFlag(args: readonly string[], flag: string): Difficulty {
  const raw = flagValue(args, flag) ?? 'hard';
  if (!(DIFFICULTIES as readonly string[]).includes(raw)) usage(`${flag}: unknown tier '${raw}' (one of ${DIFFICULTIES.join(', ')})`);
  return raw as Difficulty;
}

function seedsFlag(args: readonly string[]): number[] {
  const raw = flagValue(args, '--seeds') ?? flagValue(args, '--seed') ?? '1';
  const tokens = raw.split(',');
  if (!tokens.every((s) => /^-?\d+$/.test(s))) usage(`--seeds: expected integers, got '${raw}'`);
  return tokens.map(Number);
}

function main(): void {
  const args = process.argv.slice(2);
  const tiers = { A: tierFlag(args, '--a'), B: tierFlag(args, '--b') };
  const seeds = seedsFlag(args);
  const trace = args.includes('--trace');
  const quiet = seeds.length > 1;

  for (const seed of seeds) {
    const def = linearCpMatchDefinition({
      seed,
      participants: twoSideParticipants({ kind: 'ai', aiTier: tiers.A }, { kind: 'ai', aiTier: tiers.B }),
    });
    const { sim, ticks } = runArena({
      def,
      tiers,
      maxTicks: MAX_TICKS,
      onDecision: trace ? (t) => process.stdout.write(formatDecisionTrace(t) + '\n') : undefined,
      onTick: quiet
        ? undefined
        : (s, tick) => {
            if ((tick + 1) % STATUS_EVERY_TICKS !== 0) return;
            const owners = s.capturePoints.map((p) => p.owner ?? '-').join('');
            const live = (side: SideId) => s.dots.filter((d) => d.side === side).length;
            process.stdout.write(
              `t=${s.getElapsed().toFixed(0).padStart(3)}s points=${owners} ` +
                `A live=${live('A')} pool=${s.getPool('A')} | B live=${live('B')} pool=${s.getPool('B')}\n`,
            );
          },
    });
    const result = sim.getMatchResult();
    const outcome = result === null ? 'unresolved' : `winner=${result.winner ?? 'draw'} (${result.reason})`;
    const owners = sim.capturePoints.map((p) => p.owner ?? '-').join('');
    process.stdout.write(
      `seed=${seed} A=${tiers.A} B=${tiers.B}: ${ticks} ticks, ${outcome}, points=${owners}, ` +
        `pools A=${sim.getPool('A')} B=${sim.getPool('B')}\n`,
    );
  }
}

main();
