import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { COHESION, updateCohesion } from './cohesion';
import { Simulation } from './simulation';

function battle(rear: number) {
  const sim = new Simulation({ maxSpeed: 0, regenPerSecond: 0 });
  let id = 0;
  const defenders = [];
  for (let x = 0; x < 6; x++) for (let y = 0; y < 6; y++) {
    defenders.push(sim.addDot(createDot({ id: id++, side: 'A', pos: { x: x * 2.05, y: y * 2.05 }, maxHp: 100 })));
  }
  const attackers = [];
  for (let y = 0; y < 6; y++) {
    attackers.push(sim.addDot(createDot({ id: id++, side: 'B', pos: { x: -2.05, y: y * 2.05 }, maxHp: 100 })));
  }
  for (let y = 0; y < rear; y++) {
    attackers.push(sim.addDot(createDot({ id: id++, side: 'B', pos: { x: 12.3, y: y * 2.05 }, maxHp: 100 })));
  }
  return { sim, defenders, attackers };
}
function advance(sim: Simulation, seconds: number) {
  for (let i = 0; i < seconds * 60; i++) sim.step(1 / 60);
}

describe('formation cohesion', () => {
  it('keeps a single front and a token rear attack at full effectiveness', () => {
    for (const rear of [0, 1]) {
      const { sim, defenders } = battle(rear);
      advance(sim, 3);
      for (const d of defenders) {
        expect(d.cohesionLoss ?? 0).toBeCloseTo(0);
        expect(d.cohesionGroupId).toBe(defenders[0]!.id);
      }
    }
  });

  it('weakens the whole blob under substantial opposite fronts, with a gradual capped penalty', () => {
    const { sim, defenders, attackers } = battle(6);
    advance(sim, 1);
    expect(defenders[14]!.cohesionLoss).toBeCloseTo(1 / COHESION.buildSeconds);
    advance(sim, COHESION.buildSeconds - 1);
    for (const d of defenders) {
      expect(d.cohesionLoss).toBeCloseTo(1);
      expect(d.cohesionGroupId).toBe(defenders[0]!.id);
    }
    const before = attackers[0]!.hp;
    advance(sim, 1);
    expect(before - attackers[0]!.hp).toBeCloseTo(2 * (1 - COHESION.maxDamagePenalty));
    // Each attacking wing has only one front and retains full damage.
    for (const a of attackers) expect(a.cohesionLoss ?? 0).toBeCloseTo(0);
  });

  it('rewards a two-sided attack between equal 36-dot armies', () => {
    function fight(flank: boolean) {
      const { sim } = battle(flank ? 6 : 0);
      let id = 200;
      // Complete either one 6x6 attacker block or two 3x6 wings.
      for (let column = 1; column < (flank ? 3 : 6); column++) {
        for (let row = 0; row < 6; row++) {
          for (const x of flank ? [-2.05 * (column + 1), 12.3 + column * 2.05] : [-2.05 * (column + 1)]) {
            sim.addDot(createDot({ id: id++, side: 'B', pos: { x, y: row * 2.05 } }));
          }
        }
      }
      for (const dot of sim.dots) dot.hp = dot.maxHp = 7;
      expect(sim.dots.filter(d => d.side === 'A')).toHaveLength(36);
      expect(sim.dots.filter(d => d.side === 'B')).toHaveLength(36);
      advance(sim, 4);
      return { defenders: sim.dots.filter(d => d.side === 'A').length,
        attackers: sim.dots.filter(d => d.side === 'B').length };
    }
    const headOn = fight(false), flanked = fight(true);
    expect(headOn.defenders).toBe(headOn.attackers);
    expect(flanked.attackers).toBeGreaterThan(flanked.defenders);
    expect(flanked.defenders).toBeLessThan(headOn.defenders);
  });

  it('recovers gradually after one front disengages', () => {
    const { sim, defenders, attackers } = battle(6);
    advance(sim, COHESION.buildSeconds);
    for (const a of attackers.slice(6)) a.pos.x += 20;
    advance(sim, 1);
    expect(defenders[0]!.cohesionLoss).toBeCloseTo(1 - 1 / COHESION.recoverSeconds);
    advance(sim, COHESION.recoverSeconds - 1);
    expect(defenders[0]!.cohesionLoss).toBeCloseTo(0);
  });

  it('does not transmit disruption along a map-spanning friendly chain', () => {
    const { sim, defenders } = battle(6);
    const distant = [];
    for (let y = 6; y < 40; y++) distant.push(sim.addDot(createDot({
      id: 100 + y, side: 'A', pos: { x: 0, y: y * 2.05 }, maxHp: 100,
    })));
    advance(sim, 2);
    // The chain drags the formation's centre north, so the two fronts read a little
    // less opposed; the block is still badly disrupted while the chain's far end is not.
    expect(defenders[0]!.cohesionLoss).toBeGreaterThan(0.5);
    expect(distant.at(-1)!.cohesionLoss ?? 0).toBe(0);
  });

  it('is independent of dot array order and recovers after a formation splits', () => {
    const { sim } = battle(6);
    const dots = sim.dots;
    const targets = new Int32Array(dots.length).fill(-1);
    for (let i = 36; i < 42; i++) targets[i] = i - 36;
    for (let i = 42; i < 48; i++) targets[i] = i - 12;
    const reversed = dots.map(d => ({ ...d, pos: { ...d.pos } })).reverse();
    const reverseTargets = Int32Array.from([...targets].reverse(), t => t < 0 ? -1 : dots.length - 1 - t);
    updateCohesion(dots, targets, 2);
    updateCohesion(reversed, reverseTargets, 2);
    expect(dots.map(d => d.cohesionLoss)).toEqual(reversed.reverse().map(d => d.cohesionLoss));
    const isolated = dots[0]!;
    updateCohesion([isolated], new Int32Array([-1]), 3);
    expect(isolated.cohesionLoss).toBe(0);
  });
});
