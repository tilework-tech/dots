import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import type { DialogueEntry } from '../core/index';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';

/** Everything said in the first `seconds` of a mission on Easy, with no orders given. */
function said(id: string, seconds: number): DialogueEntry[] {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 3, 'easy'));
  for (let t = 0; t < seconds * 60 && sim.getMatchResult() === null; t++) sim.step(1 / 60);
  return [...sim.getDialogue()];
}
const text = (e: DialogueEntry): string => e.lines.map(l => l.text).join(' ');

describe('character orders say what to do and ring where (playtest 5)', { timeout: 120_000 }, () => {
  it('Coldbeck: marks the waiting station hands and gives the first bombardment as an order', () => {
    const lines = said('rail-junction', 60);
    const relief = lines.find(e => /Station hands/.test(text(e)))!;
    expect(text(relief)).toMatch(/waiting for orders/);
    expect(relief.target).toEqual({ regionId: 'relief-road' });
    const guns = lines.filter(e => /^Guns/.test(text(e)));
    expect(guns.length).toBeGreaterThan(1);
    expect(guns[0]!.order).toBe(true);
    expect(text(guns[0]!)).toMatch(/red ground/);
    expect(guns.slice(1).every(e => !e.order)).toBe(true);
  });

  it('Kingsgate: says the townsfolk walk in on their own and the job is the raiders on their roads', () => {
    const opening = said('castle', 0.1)[0]!;
    expect(text(opening)).toMatch(/on their own/);
    expect(text(opening)).toMatch(/raiders/);
    expect(text(opening)).not.toMatch(/bring them into the keep/);
  });
});

describe('reinforcement orders describe a company on its way (reinforcement entry, #159)', { timeout: 120_000 }, () => {
  it('Bracken: says the relief is coming up the east track, as it sets off, and rings the hollow it is making for', () => {
    const lines = said('bracken', 60);
    const relief = lines.find(e => /Eight more/.test(text(e)))!;
    expect(text(relief)).toMatch(/coming up the east track/);
    expect(text(relief)).not.toMatch(/Eight more in the hollow/);
    expect(text(relief)).toMatch(/into the hollow/);
    expect(relief).toMatchObject({ order: true, target: { regionId: 'hollow' } });
  });

  it('Ridge assault: says another company is coming up the west road, not that it has come up', () => {
    const lines = said('ridge-assault', 120);
    const drip = lines.find(e => /Another company/.test(text(e)))!;
    expect(text(drip)).toMatch(/coming up the west road/);
    expect(text(drip)).not.toMatch(/has come up/);
  });
});

describe('Greyfang says how the plans are taken (playtest 5 clean rerun)', () => {
  it('says a ranger must touch the scroll itself, not just stand in the map room ring', () => {
    const opening = said('pass', 0.1)[0]!;
    expect(text(opening)).toMatch(/one of us.*touch the scroll/i);
  });
});

describe('campaign warnings and changes of orders', () => {
  it.each([
    ['thornwood', /6 .*rearguard.*lose them.*wagon stops/i],
    ['wendle', /last bridge down.*everyone into Wendle.*stragglers and sappers/i],
    ['ravensburg', /knew you would come.*Jory.*stay close/i],
  ] as const)('%s states the stakes in the same exchange', (id, message) => {
    const exchanges = getScenario(id)!.ruleset.triggers.flatMap(t =>
      t.effects.flatMap(e => e.kind === 'say' ? [e.lines.map(l => l.text).join(' ')] : []));
    expect(exchanges).toContainEqual(expect.stringMatching(message));
  });

  it('warns in the opening that both sites must be held when the armoured train arrives', () => {
    expect(text(said('enemy-railhead', 0.1)[0]!)).toMatch(/both.*armoured train.*lose/i);
  });

  it('Millford gives the next objective and warns of the pursuit in the market notice', () => {
    const notices = getScenario('millford')!.ruleset.triggers.flatMap(t =>
      t.effects.flatMap(e => e.kind === 'notify' ? [e.text] : []));
    expect(notices).toContainEqual(expect.stringMatching(/held the market.*take the east gate.*behind you/i));
  });
});
