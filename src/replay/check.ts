/**
 * Check a stored recording: replay its orders and compare the outcome with the
 * result the players' clients reported when the match was played.
 */

import type { MatchResult } from '../core/simulation';
import type { MatchEndEvent } from '../logging/events';
import { runReplay } from './engine';
import { parseReplay } from './parse';

/** Cap for recordings that do not say how many ticks they cover (~1000 s at 60 Hz). */
const MAX_TICKS = 60_000;

export interface RecordingCheck {
  /** Ticks the replay ran. */
  ticks: number;
  /** What replaying the orders produced; `null` when the match did not resolve. */
  result: MatchResult | null;
  /** What was reported when the match was played; `null` for a match cut short. */
  recorded: MatchResult | null;
  /** Whether the replay ended the way the recording says the match did; `null` when no result was recorded. */
  matches: boolean | null;
}

export function checkRecording(text: string): RecordingCheck {
  const replay = parseReplay(text);
  const recorded = replay.events.find((e): e is MatchEndEvent => e.type === 'match_end')?.result ?? null;
  const { sim, ticks } = runReplay(replay, { maxTicks: replay.header.ticks ?? MAX_TICKS });
  const result = sim.getMatchResult();
  const matches = recorded === null ? null
    : result !== null && recorded.winner === result.winner && recorded.reason === result.reason;
  return { ticks, result, recorded, matches };
}
