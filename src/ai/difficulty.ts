/**
 * AI difficulty as *tuned system parameters*: every tier runs the same posture
 * brain under the same rules — no extra units, vision, or speed. What changes is how
 * sharply it plays the same system:
 *
 *   - easy   — reacts slowly, launches a wave at clearly worse than even odds, never
 *              pulls a losing wave back, and lets a hurt dot fight to the death (it
 *              bleeds, but in waves rather than a trickle); no flanking.
 *   - medium — reacts faster, launches at slightly worse than even odds, retreats a
 *              wave that has fallen to half the local opposition, rotates a dot out
 *              once it is under half health, and flanks.
 *   - hard   — fastest cadence, launches at parity in an even campaign, preserves its
 *              force by retreating early and rotating the wounded out while they still
 *              have most of their health, and re-decides soonest.
 *
 * The margins are what a tier demands at an even campaign; the brain scales them by
 * the campaign ratio (living strength plus reserves, foe over own), so every tier
 * presses harder with a reserve lead and asks for more with a deficit.
 *
 * The levers are strictly monotonic across the ladder (faster cadence, a higher
 * launch margin, a higher retreat margin, a shorter dwell, a higher rotate-out
 * health), so a higher tier is never *less* disciplined than a lower one. Every tier
 * keeps its retreat margin strictly below its launch margin — the Schmitt band that
 * stops attack/retreat flip-flopping — and its rotate-out health strictly below the
 * health a dot rejoins at.
 */

/** The named difficulty tiers, from least to most capable. */
export type Difficulty = 'easy' | 'medium' | 'hard';

/** The tuned system parameters a tier runs the shared AI with. */
export interface TierParams {
  /** Ticks between AI re-plans; smaller reacts faster. Strictly decreasing up the ladder. */
  cadence: number;
  /**
   * The force ratio (gathered wave strength over the opposition it must beat) the AI
   * demands before a wave launches at an even campaign; the brain scales it by the
   * campaign ratio. Strictly increasing up the ladder — a higher tier asks for better
   * odds than a lower one.
   */
  attackMargin: number;
  /**
   * The ratio (strike strength over its local opposition) below which a wave pulls
   * back to the anchor to heal. Strictly increasing up the ladder; always below
   * `attackMargin`. Zero means the tier fights to the death.
   */
  retreatMargin: number;
  /** Minimum seconds between posture changes (launch ↔ retreat). Strictly decreasing. */
  minCommit: number;
  /** Whether attacks route around the enemy's emptier flank instead of charging head-on. */
  flank: boolean;
  /**
   * The health at or below which a dot with a foe in reach leaves the fight to heal
   * behind its line (it rejoins once healed). Strictly increasing up the ladder; zero
   * means the tier never rotates a dot out.
   */
  rotateBelow: number;
}

const TIERS: Record<Difficulty, TierParams> = {
  easy: { cadence: 45, attackMargin: 0.8, retreatMargin: 0, minCommit: 4, flank: false, rotateBelow: 0 },
  medium: { cadence: 30, attackMargin: 0.9, retreatMargin: 0.5, minCommit: 3, flank: true, rotateBelow: 3 },
  hard: { cadence: 18, attackMargin: 1.0, retreatMargin: 0.7, minCommit: 2, flank: true, rotateBelow: 4.5 },
};

/** The tuned parameters for a tier. */
export function tierParams(difficulty: Difficulty): TierParams {
  return TIERS[difficulty];
}

/** Every tier, easiest first. */
export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'medium', 'hard'];

/** The tier a single-player launch defaults to when none is chosen. */
export const DEFAULT_DIFFICULTY: Difficulty = 'medium';

/**
 * Read a difficulty from untrusted input (e.g. a `?difficulty=` URL param),
 * falling back to {@link DEFAULT_DIFFICULTY} for anything unrecognised or missing.
 */
export function parseDifficulty(raw: string | null): Difficulty {
  if (raw !== null && (DIFFICULTIES as readonly string[]).includes(raw)) {
    return raw as Difficulty;
  }
  return DEFAULT_DIFFICULTY;
}
