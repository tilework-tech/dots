/**
 * The skirmish reinforcements setting: how many replacements each side may call up
 * over a match, or no limit at all. The player picks it in Play vs AI and the host
 * picks it for an online room; it is written into the match's `Tuning` (so it travels
 * in the synced `MatchDefinition` and every replay) by {@link withReinforcements}.
 * Campaign missions never use it: they keep their authored pools.
 */
import type { Tuning } from './matchdef';

/** One choice of the setting: a per-side pool size, or `'unlimited'`. */
export type ReinforcementChoice = 50 | 100 | 250 | 'unlimited';

/** The choices, smallest first, as the pickers list them. */
export const REINFORCEMENT_CHOICES: readonly ReinforcementChoice[] = [50, 100, 250, 'unlimited'];

/** What a skirmish plays with until the player picks otherwise. */
export const DEFAULT_REINFORCEMENTS: ReinforcementChoice = 100;

/** A stored or received value as a choice, or `null` when it is not one. */
export function parseReinforcementChoice(value: unknown): ReinforcementChoice | null {
  return REINFORCEMENT_CHOICES.find((choice) => choice === value) ?? null;
}

/** How a picker and the online room show a choice. */
export function reinforcementLabel(choice: ReinforcementChoice): string {
  return choice === 'unlimited' ? 'Unlimited' : `${choice} per side`;
}

/** The online room's line about its setting, shown to the host and the joiner before the start. */
export function roomReinforcementsText(choice: ReinforcementChoice): string {
  return choice === 'unlimited' ? 'Both sides have unlimited reinforcements.' : `Each side gets ${choice} reinforcements.`;
}

/**
 * `tuning` with every side's pool set by `choice`. A number sets the shared pool and
 * clears any per-side pool override; `'unlimited'` sets {@link Tuning.unlimitedReinforcements}
 * and leaves the numeric pool as it was (ignored while the flag is set).
 */
export function withReinforcements(tuning: Tuning, choice: ReinforcementChoice): Tuning {
  const { unlimitedReinforcements: _drop, sideForces, ...rest } = tuning;
  const forces = sideForces === undefined
    ? undefined
    : Object.fromEntries(Object.entries(sideForces).map(([side, { reinforcementPool: _pool, ...keep }]) => [side, keep]));
  return {
    ...rest,
    ...(forces === undefined ? {} : { sideForces: forces }),
    ...(choice === 'unlimited' ? { unlimitedReinforcements: true as const } : { reinforcementPool: choice }),
  };
}

/** The setting a match was built with: `'unlimited'`, else its shared pool size. */
export function reinforcementsOf(tuning: Pick<Tuning, 'reinforcementPool' | 'unlimitedReinforcements'>): number | 'unlimited' {
  return tuning.unlimitedReinforcements === true ? 'unlimited' : tuning.reinforcementPool;
}
