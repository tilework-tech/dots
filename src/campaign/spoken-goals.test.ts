import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { getScenario, listScenarios } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords } from './spoken-goals.testkit';

// The Hunt is the controls lesson; nobody anywhere else talks about controls.
describe('spoken goals across the catalogue', () => {
  it('no control words outside the Hunt, in any mission', () => {
    for (const { id } of listScenarios()) if (id !== 'hunt') expectNoControlWords(id);
  });

  // A warning that a loss is coming must come before it, never with it: on the tick the match
  // is lost the cast says nothing (the result screen speaks for itself).
  it('says nothing on the tick an idle player loses', () => {
    const problems: string[] = [];
    for (const { id } of listScenarios()) {
      if (id === 'hunt') continue;
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'medium'));
      let tick = 0;
      while (sim.getMatchResult() === null && tick < 60 * 600) { sim.step(1 / 60); tick++; }
      const lostAt = Math.round(sim.getElapsed() * 60);
      for (const e of sim.getDialogue()) if (e.tick >= lostAt) problems.push(`${id} at ${e.tick}: "${e.lines[0]!.text}"`);
    }
    expect(problems).toEqual([]);
  }, 180_000);
});
