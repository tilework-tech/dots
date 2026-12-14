import { describe, expect, it } from 'vitest';
import { buildMatchDefinition, objectivesForDef } from '../app/setup';
import { createMatchSimulation } from '../app/match';
import type { Dot } from '../core/dot';
import { LockstepSession } from '../net/lockstep';
import { AiController } from './controller';
import { SinglePlayerDriver } from './driver';

const DT = 1 / 60;

function mediumSkirmish() {
  const built = buildMatchDefinition({ modeId: 'linear-cp', mapId: 'union-station', seed: 7,
    layout: { sides: 2, perSide: 1 }, humanCount: 1, aiTier: 'medium' });
  if (!built.ok) throw new Error(built.reason);
  const { sim } = createMatchSimulation(built.def);
  const ai = new AiController('B', { difficulty: 'medium', skirmish: true, objectivesFor: objectivesForDef(built.def) });
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), ai);
  return { sim, driver };
}

/**
 * The same shipped armies and resources, arranged just before meeting in the station's clear centre lane,
 * the enemy at `(ex, 100 + dy)`.
 */
function encounter(pincer: boolean, ex = 190, dy = 0) {
  const { sim, driver } = mediumSkirmish();
  // Let the normal opening order reach its scheduled tick before staging the encounter.
  driver.runFrame(sim, DT, 3);
  const own = sim.dots.filter(d => d.side === 'A');
  const enemy = sim.dots.filter(d => d.side === 'B');
  function place(dots: Dot[], x: number) {
    for (const [k, dot] of dots.entries()) {
      dot.pos = { x: x + ((k % 4) - 1.5) * 2.2, y: 100 + dy + (Math.floor(k / 4) - (Math.ceil(dots.length / 4) - 1) / 2) * 2.2 };
      dot.vel = { x: 0, y: 0 };
      dot.target = null;
      dot.waypoints = [];
      dot.arrived = true;
      delete dot.watching;
    }
  }
  const pin = pincer ? own.slice(0, 12) : own;
  const hammer = pincer ? own.slice(12) : [];
  place(enemy, ex);
  place(pin, 160);
  place(hammer, 220);
  function send(dots: Dot[]) {
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: dots.map(d => d.id) }, path: [{ x: ex, y: 100 + dy }] });
  }
  send(pin);
  if (pincer) send(hammer);
  for (let t = 0; t < 15 * 60; t++) {
    driver.runFrame(sim, DT, 1);
  }
  return {
    own: own.filter(d => d.hp > 0).length,
    enemy: enemy.filter(d => d.hp > 0).length,
  };
}

describe('Medium skirmish tactical payoff', () => {
  it('lets an equal-force pincer leave at most 70% of the enemy wave that survives head-on, through the solo driver', () => {
    // Over a spread of meeting points: one staging alone swings by a dot or two either way with any
    // change to how the armies walk in. Before the pathing rework, the pincer halved the head-on
    // survivors at only 3 of these 15 stagings; averaged over all 15 it left 65% (66% after).
    const totals = { straight: { own: 0, enemy: 0 }, pincer: { own: 0, enemy: 0 } };
    for (const ex of [186, 188, 190, 192, 194]) {
      for (const dy of [-2, 0, 2]) {
        for (const [kind, result] of [['straight', encounter(false, ex, dy)], ['pincer', encounter(true, ex, dy)]] as const) {
          totals[kind].own += result.own;
          totals[kind].enemy += result.enemy;
        }
      }
    }
    expect(totals.pincer.enemy).toBeLessThanOrEqual(totals.straight.enemy * 0.7);
    expect(totals.pincer.own).toBeGreaterThan(totals.pincer.enemy);
    expect(totals.pincer.own).toBeGreaterThan(totals.straight.own);
  }, 120_000);

  it('lets a defended base preserve its army and some reserves through two minutes of Medium attacks', () => {
    const { sim, driver } = mediumSkirmish();
    let executed = 0;
    for (let t = 0; t < 120 * 60 && !sim.getMatchResult(); t++) executed += driver.runFrame(sim, DT, 1);
    expect(executed).toBe(120 * 60);
    expect(sim.capturePoints[0]!.owner).toBe('A');
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getPool('A')).toBeGreaterThan(0);
    expect(sim.dots.filter(d => d.side === 'A' && d.hp > 0).length).toBeGreaterThanOrEqual(20);
    expect(sim.getLostCount('B')).toBeGreaterThan(sim.getLostCount('A'));
  }, 120_000);
});
