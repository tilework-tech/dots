import { describe, expect, it } from 'vitest';
import { createCapturePoint, createDot, createPayload, DEFAULT_TUNING, Simulation, VILLAGE_DEFAULTS } from '../core/index';
import type { MapData, Side } from '../core/index';
import { attackDefendMode } from './attack-defend';
import { escortMode } from './escort';

const sides: Side[] = [
  { id: 'A', color: '#00f', role: 'attacker' },
  { id: 'B', color: '#f00', role: 'defender' },
];
const tuning = { ...DEFAULT_TUNING, reinforcementPool: 0, timeLimit: 0.1 };
function step(sim: Simulation, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.step(1 / 60);
}

function pointMatch(): Simulation {
  const point = createCapturePoint({ id: 'p0', pos: { x: 40, y: 40 }, radius: 10, owner: 'B' });
  const map: MapData = { version: 1, bounds: { width: 200, height: 100 }, symmetry: 'none', entities: [point] };
  const ruleset = attackDefendMode.buildRuleset(sides, map, tuning);
  return new Simulation({ sides: ['A', 'B'], capturePoints: [point],
    ruleset: { ...ruleset, assault: { ...ruleset.assault!, setupTicks: 2 } } });
}

describe('two-leg assault matches', () => {
  it('waits through setup, swaps point ownership and attackers, then compares progress', () => {
    const sim = pointMatch();
    sim.capturePoints[0]!.owner = 'A';
    step(sim, 2);
    expect(sim.getMatchStatus().assault?.round).toBe(1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 1);
    expect(sim.getMatchStatus().assault).toMatchObject({ round: 2, attacker: 'B', setupTicks: 2,
      results: [{ side: 'A', progress: 1, ticks: 1 }] });
    expect(sim.capturePoints[0]).toMatchObject({ owner: 'A', capturableBy: ['B'] });
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 8);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'assault-comparison' });
  });

  it('empties the villages for the second leg', () => {
    const point = createCapturePoint({ id: 'p0', pos: { x: 40, y: 40 }, radius: 10, owner: 'B' });
    const map: MapData = { version: 1, bounds: { width: 200, height: 100 }, symmetry: 'none', entities: [point] };
    const ruleset = attackDefendMode.buildRuleset(sides, map, tuning);
    const villages = { ...VILLAGE_DEFAULTS, sites: [{ id: 'v', name: 'Ashby', pos: { x: 120, y: 60 }, radius: 11, company: { A: 4, B: 4 } }] };
    const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [point], villages,
      ruleset: { ...ruleset, assault: { ...ruleset.assault!, setupTicks: 2 } } });
    sim.villages[0]!.owner = 'A';
    sim.capturePoints[0]!.owner = 'A';
    step(sim, 3);
    expect(sim.getMatchStatus().assault?.round).toBe(2);
    expect(sim.villages[0]).toMatchObject({ owner: null, progress: 0, mustering: null });
  });

  it('counts the second leg as a whole-board reset, so a viewer can tell it from a battle', () => {
    const sim = pointMatch();
    sim.capturePoints[0]!.owner = 'A';
    step(sim, 2);
    expect(sim.getBoardResets()).toBe(0);
    step(sim, 1);
    expect(sim.getBoardResets()).toBe(1);
  });

  it('uses completion time to break equal progress and draws when both legs are equal', () => {
    const sim = pointMatch();
    step(sim, 4); // setup plus two active ticks before A finishes
    sim.capturePoints[0]!.owner = 'A';
    step(sim, 1);
    step(sim, 2); // second setup
    sim.capturePoints[0]!.owner = 'B';
    step(sim, 1); // B completes faster
    expect(sim.getMatchResult()?.winner).toBe('B');

    const draw = pointMatch();
    step(draw, 16); // both sides exhaust their setup and six-tick round without capturing
    expect(draw.getMatchResult()).toEqual({ winner: null, reason: 'assault-comparison' });
  });

  it('restores each side its own reinforcement pool for the return leg', () => {
    const point = createCapturePoint({ id: 'p0', pos: { x: 40, y: 40 }, radius: 10, owner: 'B' });
    const map: MapData = { version: 1, bounds: { width: 200, height: 100 }, symmetry: 'none', entities: [point] };
    const ruleset = attackDefendMode.buildRuleset(sides, map, tuning);
    const sim = new Simulation({ sides: ['A', 'B'], capturePoints: [point], reinforcementPool: { A: 3, B: 10 },
      ruleset: { ...ruleset, assault: { ...ruleset.assault!, setupTicks: 2 } } });
    // A frail attacker dies to an immortal defender during the first leg, spending A's pool.
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 100, y: 80 }, hp: 0.01 }));
    sim.addDot(createDot({ id: 2, side: 'B', pos: { x: 102, y: 80 }, maxHp: 1000 }));
    step(sim, 4);
    expect(sim.getPool('A')).toBe(2);

    while (sim.getMatchStatus().assault?.round === 1) step(sim, 1);

    expect(sim.getPool('A')).toBe(3);
    expect(sim.getPool('B')).toBe(10);
  });

  it('resets the payload and army for the return leg before awarding the better delivery', () => {
    const cart = createPayload({ id: 'cart', side: 'A', path: [{ x: 0, y: 0 }, { x: 1, y: 0 }], progressTicks: 2, radius: 50 });
    const map: MapData = { version: 1, bounds: { width: 200, height: 100 }, symmetry: 'none', entities: [cart] };
    const ruleset = escortMode.buildRuleset(sides, map, tuning);
    const sim = new Simulation({ sides: ['A', 'B'], payloads: [cart], reinforcementPool: 1,
      ruleset: { ...ruleset, assault: { ...ruleset.assault!, setupTicks: 2 } } });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 0, y: 0 }, maxHp: 1000 }));
    step(sim, 2);
    expect(sim.payloads[0]!.progress).toBe(0);
    step(sim, 2);
    expect(sim.getMatchStatus().assault).toMatchObject({ round: 2, attacker: 'B', results: [{ side: 'A', progress: 2, ticks: 2 }] });
    expect(sim.payloads[0]).toMatchObject({ side: 'B', progress: 0 });
    expect(sim.dots).toHaveLength(1);
    expect(sim.dots[0]!.id).not.toBe(1);
    expect(sim.getMatchResult()).toBeNull();
    step(sim, 8);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'assault-comparison' });
  });
});
