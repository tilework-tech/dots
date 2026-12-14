import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { getScenario } from '../campaign/catalogue';
import { scenarioMatchDefinition } from '../campaign/scenario';
import type { Scenario } from '../campaign/scenario';
import type { Simulation } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { DialogueDirector, runDialogueTicks } from './dialogue';
import { createMatchSimulation } from './match';
import { objectivesForDef } from './setup';

const DT = 1 / 60;
const ORDER_TICK = 90;

const base = getScenario('outpost')!;
const withOrder: Scenario = {
  ...base,
  ruleset: {
    ...base.ruleset,
    triggers: [...base.ruleset.triggers.map(t => ({ ...t, effects: t.effects.filter(e => e.kind !== 'say') })), {
      id: 'zz-order', when: 'everyTick', once: true, enabled: true,
      conditions: [{ kind: 'timerElapsed', ticks: ORDER_TICK }],
      effects: [{ kind: 'say', lines: [{ speaker: 'brand', text: 'Hold the gate.' }], order: true, pause: true }],
    }],
  },
};

function start(): { sim: Simulation; driver: SinglePlayerDriver; director: DialogueDirector; seen: { next: number } } {
  const definition = scenarioMatchDefinition(withOrder, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  const director = new DialogueDirector({ canPause: true, pauseForOrders: true, cast: {}, typingRate: Infinity });
  return { sim, driver, director, seen: { next: 0 } };
}

/** One rendered frame of up to `steps` ticks, feeding new lines to the director after each. */
function frame(m: ReturnType<typeof start>, steps: number, now: number): number {
  if (m.director.blocking) return 0;
  return runDialogueTicks(m.driver, m.sim, DT, steps, () => {
    const fresh = m.sim.getDialogue(m.seen.next);
    m.seen.next += fresh.length;
    m.director.receive(fresh, { now });
    return m.director.blocking;
  });
}

const fingerprint = (sim: Simulation): string =>
  [...sim.dots].sort((a, b) => a.id - b.id).map(d => `${d.id}:${d.pos.x}:${d.pos.y}:${d.hp}`).join('|');

describe('ticking around an order that pauses', () => {
  it('stops on the tick the order is said, even mid-frame, and runs no ticks while it is open', () => {
    const straight = start();
    let untilSaid = 0;
    while (straight.sim.getDialogue().length === 0 && untilSaid < 600) untilSaid += straight.driver.runFrame(straight.sim, DT, 1);

    const m = start();
    let ticks = 0;
    for (let f = 0; f < 40; f++) ticks += frame(m, 7, f / 60);
    expect(m.director.blocking).toBe(true);
    expect(untilSaid % 7, 'the order must fall mid-frame for this test to mean anything').not.toBe(0);
    expect(ticks).toBe(untilSaid);
    const elapsed = m.sim.getElapsed();
    for (let f = 0; f < 100; f++) expect(frame(m, 7, 1 + f / 60)).toBe(0);
    expect(m.sim.getElapsed()).toBe(elapsed);
  });

  it('keeps playing while the player is mid-drag as an order is said, then pauses once they let go', () => {
    const m = start();
    let holding = true;
    const tick = (now: number): number => {
      if (m.director.update(now, holding)) return 0;
      return runDialogueTicks(m.driver, m.sim, DT, 1, () => {
        const fresh = m.sim.getDialogue(m.seen.next);
        m.seen.next += fresh.length;
        m.director.receive(fresh, { now, holding });
        return m.director.blocking;
      });
    };
    let ticks = 0;
    for (let f = 0; f < ORDER_TICK + 30; f++) ticks += tick(f / 60);
    expect(m.sim.getDialogue().length).toBe(1);
    expect(ticks).toBe(ORDER_TICK + 30);
    const elapsed = m.sim.getElapsed();
    holding = false;
    for (let f = 0; f < 30; f++) expect(tick((ORDER_TICK + 30 + f) / 60)).toBe(0);
    expect(m.sim.getElapsed()).toBe(elapsed);
  });

  it('runs every planned tick when nothing is said', () => {
    const m = start();
    expect(frame(m, 5, 0)).toBe(5);
  });

  it('plays the same battle after the pause as a match that never paused', () => {
    const paused = start();
    let ticks = 0;
    while (ticks < 600) {
      if (paused.director.blocking) paused.director.advance(5);
      ticks += frame(paused, Math.min(5, 600 - ticks), ticks / 60);
    }
    const straight = start();
    for (let t = 0; t < 600; t++) straight.driver.runFrame(straight.sim, DT, 1);
    expect(fingerprint(paused.sim)).toBe(fingerprint(straight.sim));
  });
});
