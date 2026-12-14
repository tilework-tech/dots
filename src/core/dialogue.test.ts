import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import type { Scenario } from '../campaign/scenario';
import { LockstepSession } from '../net/lockstep';
import type { Effect, Ruleset, Simulation } from './index';

const DT = 1 / 60;

function fingerprint(sim: Simulation): string {
  const dots = [...sim.dots].sort((a, b) => a.id - b.id).map(d => `${d.id}:${d.pos.x}:${d.pos.y}:${d.hp}`).join('|');
  const result = sim.getMatchResult();
  return `${dots} ${result === null ? 'none' : `${result.winner}:${result.reason}`}`;
}

function withRuleset(base: Scenario, ruleset: Ruleset): Scenario {
  return { ...base, ruleset };
}

/** The mission with a line said beside every objective it sets, and one more at 2 s. */
function talkative(base: Scenario): Scenario {
  const say = (text: string): Effect => ({ kind: 'say', lines: [{ speaker: 'maren', text }], order: true });
  return withRuleset(base, {
    ...base.ruleset,
    triggers: [
      ...base.ruleset.triggers.map(t => ({ ...t, effects: t.effects.flatMap(e => (e.kind === 'setObjective' ? [say(e.text), e] : e.kind === 'say' ? [] : [e])) })),
      { id: 'zz-chatter', when: 'everyTick', conditions: [{ kind: 'timerElapsed', ticks: 120 }], effects: [{ kind: 'say', lines: [{ speaker: 'tam', text: 'Quiet out here.' }] }], once: true, enabled: true },
    ],
  });
}

function play(scenario: Scenario, seconds: number): Simulation {
  const definition = scenarioMatchDefinition(scenario, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  for (let tick = 0; tick < seconds * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
  return sim;
}

describe('mission dialogue', () => {
  const outpost = getScenario('outpost')!;

  it('records each line a mission says, in order, with the tick it was said on', () => {
    const sim = play(talkative(outpost), 3);
    const said = sim.getDialogue();
    expect(said.length).toBeGreaterThanOrEqual(2);
    expect(said[0]!.order).toBe(true);
    expect(said[0]!.lines[0]!.speaker).toBe('maren');
    const chatter = said.find(e => e.lines[0]!.text === 'Quiet out here.')!;
    expect(chatter.order).toBe(false);
    expect(chatter.tick).toBeGreaterThanOrEqual(120);
    expect(said.map(e => e.seq)).toEqual(said.map((_, i) => i));
  });

  it('reads only what was said since a sequence number', () => {
    const sim = play(talkative(outpost), 3);
    const all = sim.getDialogue();
    expect(sim.getDialogue(all.length)).toEqual([]);
    expect(sim.getDialogue(all.length - 1)).toEqual([all[all.length - 1]]);
  });

  it('keeps several lines of one effect in order, with whether it pauses and what it points at', () => {
    const scenario = withRuleset(outpost, { ...outpost.ruleset, triggers: [...outpost.ruleset.triggers.map(t => ({ ...t, effects: t.effects.filter(e => e.kind !== 'say') })), {
      id: 'zz-say', when: 'everyTick', conditions: [], once: true, enabled: true,
      effects: [{ kind: 'say', order: true, pause: true, target: { regionId: 'outpost' }, lines: [{ speaker: 'brand', text: 'One.' }, { speaker: 'maren', text: 'Two.' }] }],
    }] });
    const said = play(scenario, 1).getDialogue();
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ order: true, pause: true, target: { regionId: 'outpost' }, lines: [{ speaker: 'brand', text: 'One.' }, { speaker: 'maren', text: 'Two.' }] });
  });

  it('leaves the battle exactly as it would be without the lines', () => {
    expect(fingerprint(play(talkative(outpost), 40))).toBe(fingerprint(play(outpost, 40)));
  });
});
