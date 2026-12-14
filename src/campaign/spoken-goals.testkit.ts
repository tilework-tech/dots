/**
 * What the cast must say: with no objective strip, a mission's opening
 * lines state its goal and every way it can be lost, and nobody outside the Hunt talks
 * about controls. Each mission's own test file calls these.
 */
import { expect } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { getScenario } from './catalogue';
import { PLAYER_SIDE, scenarioMatchDefinition } from './scenario';

/** Control words a character must not say outside the Hunt. */
export const CONTROL_WORDS = /\b(click|clicks|tap|taps|press|presses|drag|drags|whole army|select|button|pinch|zoom)\b|\bhold on the\b/i;

/** Everything the cast says on the mission's first tick, as one text. */
export function openingSpeech(id: string): string {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
  sim.step(1 / 60);
  return sim.getDialogue().filter(e => e.tick <= 1).flatMap(e => e.lines.map(l => l.text)).join(' ');
}

/** The ways the mission can be lost, by declared reason. */
export function lossReasons(id: string): string[] {
  const reasons = new Set<string>();
  for (const t of getScenario(id)!.ruleset.triggers) for (const e of t.effects) {
    const lost = (e.kind === 'declareVictory' && e.side !== PLAYER_SIDE) || (e.kind === 'declareDefeat' && e.side === PLAYER_SIDE);
    if (lost && 'reason' in e && e.reason !== undefined) reasons.add(e.reason);
  }
  return [...reasons].sort();
}

/** The opening names the goal and each loss: `said` pairs every loss reason (and `goal`) with how the cast puts it. */
export function expectStatedAtStart(id: string, said: { goal: RegExp } & Record<string, RegExp>): void {
  const { goal, ...losses } = said;
  expect(Object.keys(losses).sort(), `${id}: every way to lose is listed`).toEqual(lossReasons(id));
  const speech = openingSpeech(id);
  expect(speech, `${id}: the goal`).toMatch(goal);
  for (const [reason, phrase] of Object.entries(losses)) expect(speech, `${id}: loss '${reason}'`).toMatch(phrase);
}

/** Check the mission text both on screen and in speech. */
export function expectNoControlWords(id: string): void {
  const scenario = getScenario(id)!;
  const copy = scenario.ruleset.triggers.flatMap(t => t.effects.flatMap(e =>
    e.kind === 'say' ? e.lines.map(l => l.text) : e.kind === 'setObjective' || e.kind === 'notify' ? [e.text] : []));
  expect([scenario.briefing, ...copy].filter(text => CONTROL_WORDS.test(text))).toEqual([]);
}
