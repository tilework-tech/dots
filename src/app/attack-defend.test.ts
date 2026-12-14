import { SinglePlayerDriver } from '../ai/driver';
import { LockstepSession } from '../net/lockstep';
import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { listAuthoredMaps } from '../core/authored-maps';
import { regionsOf } from '../core/map';
import { pointInRegion } from '../core/flag';
import type { Simulation } from '../core/simulation';
import { createMatchSimulation } from './match';
import { fixedMatchDefinition, proceduralMatchDefinition, objectivesForDef } from './setup';

const mode = 'attack-defend';
function match(id: string, fog: 'known' | 'hidden' = 'known') {
  const result = id === 'random'
    ? proceduralMatchDefinition(mode, 17, 'medium', undefined, 'extra', fog, 8)
    : fixedMatchDefinition(mode, 17, 'medium', id, undefined, fog, 8);
  if (!result.ok) throw Error(result.reason);
  const def = result.def;
  def.ruleset!.assault!.setupTicks = 1;
  def.tuning.respawnDelay = 0.1;
  return def;
}
function swap(sim: Simulation) {
  for (const p of sim.capturePoints) p.owner = 'A';
  sim.step(1 / 60);
  expect(sim.getMatchStatus().assault?.attacker).toBe('B');
}

describe.each(['random', ...listAuthoredMaps(mode).map(m => m.id)])('%s attack/defend', id => {
  it('has three successive pushes across the map and defensible ground behind the line', () => {
    const def = match(id);
    const { sim, world } = createMatchSimulation(def);
    const [first, middle, rear] = sim.capturePoints.map(p => p.pos.x);
    expect(first!).toBeLessThan(world.width / 4);
    expect(rear!).toBeGreaterThan(world.width * 0.75);
    expect(Math.min(middle! - first!, rear! - middle!)).toBeGreaterThanOrEqual(85);
    const ground = regionsOf(def.map!);
    expect(ground.some(r => r.ground === 'height' && pointInRegion(sim.getSpawn('B'), r))).toBe(true);
    expect(ground.some(r => r.ground === 'cover' && r.pos.x > world.width / 2)).toBe(true);
  });

  it('puts villages on staggered flanks, with the same reward for either occupant', () => {
    const sites = match(id).tuning.villages!.sites;
    expect(sites).toHaveLength(8);
    for (const { pos, company } of sites) {
      expect(Math.abs(pos.y - 100)).toBeGreaterThanOrEqual(35);
      expect(sites.some(s => s.pos.x === 320 - pos.x && s.pos.y === 200 - pos.y)).toBe(false);
      expect(company.A).toBe(company.B);
    }
  });

  it('deploys both armies on their role’s ground in both halves, resetting exploration', () => {
    const { sim } = createMatchSimulation(match(id, 'hidden'));
    for (const [attack, defend] of [['A', 'B'], ['B', 'A']] as const) {
      if (attack === 'B') swap(sim);
      const home = sim.getSpawn(defend);
      expect(home.x).toBeGreaterThan(230);
      expect(sim.dots.filter(d => d.side === defend).every(d => Math.hypot(d.pos.x - home.x, d.pos.y - home.y) < 10)).toBe(true);
      expect(sim.dots.filter(d => d.side === attack).every(d => d.pos.x < 30)).toBe(true);
      expect(sim.knowledgeOf(attack)!.knows(home)).toBe(false);
      expect(sim.knowledgeOf(defend)!.knows(home)).toBe(true);
      sim.step(1 / 60);
    }
  });

  it('walks replacements in from their own ends after the front advances in either half', () => {
    const { sim, world } = createMatchSimulation(match(id));
    for (const attacker of ['A', 'B']) {
      if (attacker === 'B') swap(sim);
      sim.step(1 / 60);
      sim.capturePoints[0]!.owner = attacker;
      const ids = new Set(sim.dots.map(d => d.id));
      for (const side of ['A', 'B']) sim.dots.find(d => d.side === side)!.hp = 0;
      const arrivals = [];
      for (let t = 0; t < 30 && arrivals.length < 2; t++) {
        sim.step(1 / 60);
        for (const d of sim.dots) {
          if (ids.has(d.id)) continue;
          arrivals.push(d);
          ids.add(d.id);
          if (d.side === attacker) expect(d.pos.x).toBeLessThan(0);
          else expect(d.pos.x).toBeGreaterThan(world.width);
          const dest = d.waypoints.at(-1) ?? d.target!;
          expect(d.side === attacker ? dest.x < 120 : dest.x > 200).toBe(true);
        }
      }
      expect(arrivals.map(d => d.side).sort()).toEqual(['A', 'B']);
      for (let t = 0; t < 90; t++) sim.step(1 / 60);
      expect(arrivals.every(d => d.pos.x > 0 && d.pos.x < world.width)).toBe(true);
    }
  });
});

it('keeps a defending AI reserve in depth, then attacks the unlocked point as B', () => {
  const def = match('terminal-assault');
  delete def.tuning.villages;
  const { sim } = createMatchSimulation(def);
  const ai = new AiController('B', { objectivesFor: objectivesForDef(def), skirmish: true, cadence: 1 });
  sim.step(1 / 60);
  const orders = ai.decideSimulation(sim);
  const forward = orders.filter(o => o.path.at(-1)!.x < 160).flatMap(o => o.selection.kind === 'ids' ? o.selection.ids : []);
  expect(forward.length).toBeGreaterThan(0);
  expect(forward.length).toBeLessThan(sim.dots.filter(d => d.side === 'B').length);
  swap(sim);
  sim.step(1 / 60);
  for (const cp of sim.capturePoints) {
    expect(ai.decideSimulation(sim).some(o => Math.hypot(o.path.at(-1)!.x - cp.pos.x, o.path.at(-1)!.y - cp.pos.y) < cp.radius)).toBe(true);
    cp.owner = 'B';
    cp.capturableBy = [];
  }
});

it('scouts and completes an unopposed hidden course as the returning attacker', () => {
  const def = match('random', 'hidden');
  def.tuning.reinforcementPool = 0;
  const { sim } = createMatchSimulation(def);
  sim.step(1 / 60);
  swap(sim);
  for (const dot of sim.dots) if (dot.side === 'A') dot.hp = 0;
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { objectivesFor: objectivesForDef(def), skirmish: true }));
  for (let i = 0; i < 9000 && !sim.getMatchResult(); i++) driver.runFrame(sim, 1 / 60, 1);
  expect(sim.capturePoints.map(p => p.owner)).toEqual(['B', 'B', 'B']);
});
