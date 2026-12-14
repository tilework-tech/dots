import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';

// These missions teach different deadlines and point losses. Read the live HUD
// contract, so a rule hidden behind a later phase cannot satisfy the checks.
describe('remaining Act 1 deciding rules', () => {
  it.each(['bracken', 'rail-junction'])('shows %s’s absolute loss deadline from the first tick', (id) => {
    const scenario = getScenario(id)!;
    const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
    sim.step(1 / 60);
    const objective = sim.getMatchStatus().objective!;
    const counters = [objective.progress, ...(objective.also ?? [])];
    expect(hudViewModel({ timeRemaining: scenario.timeLimit, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, mission: objective }).mission?.progress).toMatch(/nightfall|trains caught/i);
    expect(counters.some((c) => c?.target === scenario.timeLimit && /nightfall|trains caught/i.test(c.label ?? ''))).toBe(true);
  });

  it('keeps the outpost loss visible beside the opening hold', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('outpost')!, 3, 'medium'));
    sim.step(1 / 60);
    const objective = sim.getMatchStatus().objective!;
    expect(objective.also?.some((c) => c.done === 1 && c.target === 1 && /outpost/i.test(c.label ?? ''))).toBe(true);
  });

  it('marks only the two ambush clearings before Bracken’s escape opens', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('bracken')!, 3, 'medium'));
    sim.step(1 / 60);
    expect(sim.regions.filter((r) => r.marked).map((r) => r.id).sort()).toEqual(['north-bend', 'south-bend']);
  });

  it('does not disclose enemy entry roads in Bracken’s convoy calls', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('bracken')!, 3, 'medium'));
    const lines = new Set<string>();
    for (let t = 0; t < 60 * 130 && !sim.getMatchResult(); t++) {
      sim.step(1 / 60);
      lines.add(sim.getMatchStatus().objective?.text ?? '');
    }
    expect([...lines].some((line) => /convoy/i.test(line))).toBe(true);
    for (const line of lines) expect(line).not.toMatch(/\b(north|south|east|west) road\b/i);
  });
});
