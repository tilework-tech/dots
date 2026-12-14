/**
 * Headless replay CLI (run via `npm run replay -- <log.jsonl> [flags]`, tsx).
 *
 *   npm run replay -- logs/<file>.jsonl                 # faithful playback
 *   npm run replay -- logs/<file>.jsonl --vs hard       # recorded side vs a live hard AI
 *   npm run replay -- logs/<file>.jsonl --out logs/x.jsonl   # also write a fresh log
 *
 * A stored match recording (`.jsonl.gz`) is read directly, and its playback is
 * checked against the result recorded when the match was played (exit code 1 on a
 * mismatch).
 *
 * Prints the match result summary. The evaluation loop for "does the AI now beat this
 * recording": re-run a recorded game against any tier and read the fresh log.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import process from 'node:process';
import { parseDifficulty } from '../ai/difficulty';
import type { LogEvent } from '../logging/events';
import { serializeEvents } from '../logging/sink';
import { checkRecording } from '../replay/check';
import { runReplay } from '../replay/engine';
import { parseReplay } from '../replay/parse';

/** Safety cap so an unresolved replay still terminates (~1000s at 60Hz). */
const MAX_TICKS = 60_000;

function flagValue(args: readonly string[], flag: string): string | null {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1]! : null;
}

function main(): void {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (file === undefined) {
    process.stderr.write('usage: npm run replay -- <log.jsonl> [--vs <easy|medium|hard>] [--out <log.jsonl>]\n');
    process.exit(1);
    return;
  }

  const bytes = readFileSync(file);
  const text = (file.endsWith('.gz') ? gunzipSync(bytes) : bytes).toString('utf8');
  const replay = parseReplay(text);
  const vsTier = flagValue(args, '--vs');
  if (replay.header.build !== undefined && vsTier === null) {
    const check = checkRecording(text);
    const show = (r: typeof check.result): string => r === null ? 'unresolved' : `winner=${r.winner ?? 'draw'} (${r.reason})`;
    process.stdout.write(`replayed ${file} [recording, build ${replay.header.build}, ${replay.header.end}]: ${check.ticks} ticks, ${show(check.result)}; recorded ${show(check.recorded)}: ${check.matches === null ? 'UNVERIFIED' : check.matches ? 'MATCH' : 'MISMATCH'}\n`);
    if (check.matches === false) process.exitCode = 1;
    return;
  }
  const out = flagValue(args, '--out');

  const fresh: LogEvent[] = [];
  const { sim, ticks } = runReplay(replay, {
    maxTicks: MAX_TICKS,
    vs: vsTier === null ? undefined : { aiTeam: 'B', difficulty: parseDifficulty(vsTier) },
    onEvent: out === null ? undefined : (e) => fresh.push(e),
  });

  const result = sim.getMatchResult();
  const mode = vsTier === null ? 'playback' : `vs ${parseDifficulty(vsTier)} (B)`;
  const outcome = result === null ? 'unresolved' : `winner=${result.winner ?? 'draw'} (${result.reason})`;
  process.stdout.write(`replayed ${file} [${mode}]: ${ticks} ticks, ${outcome}\n`);

  if (out !== null) {
    writeFileSync(out, serializeEvents(fresh));
    process.stdout.write(`wrote ${fresh.length} events to ${out}\n`);
  }
}

main();
