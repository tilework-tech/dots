/**
 * Authoring helpers for mission dialogue (`say` effects, see `src/app/dialogue.ts` for how
 * they show). Each order sets the objective announced to screen readers. The map
 * shows its counters while play continues.
 */
import type { DialogueTarget, Effect } from '../core/index';

/** One spoken line: a portrait id and what they say. */
export type Line = readonly [speaker: string, text: string];

type Objective = Extract<Effect, { kind: 'setObjective' }>;

const lines = (said: readonly Line[]) => said.map(([speaker, text]) => ({ speaker, text }));

/** An order and the objective line it sets; with `pause`, the solo campaign stops while it is read. */
export function order(said: readonly Line[], objective: Objective, extra: { target?: DialogueTarget; pause?: true } = {}): Effect[] {
  return [{ kind: 'say', lines: lines(said), order: true, ...extra }, objective];
}

/** Lines spoken over play, without pausing. */
export function chatter(...said: Line[]): Effect {
  return { kind: 'say', lines: lines(said) };
}
