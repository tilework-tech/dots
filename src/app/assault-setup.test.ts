import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { listAuthoredMaps } from '../core/authored-maps';
import { pointInRegion } from '../core/flag';
import { payloadPosition } from '../core/payload';
import { regionsOf } from '../core/map';
import { LockstepSession } from '../net/lockstep';
import { createMatchSimulation } from './match';
import { fixedMatchDefinition, objectivesForDef, proceduralMatchDefinition } from './setup';

const dt = 1 / 60;
const modes = ['attack-defend', 'escort'] as const;
type Mode = typeof modes[number];

function match(mode: Mode, map = 'random', fog: 'known' | 'hidden' = 'known') {
  const built = map === 'random'
    ? proceduralMatchDefinition(mode, 17, 'medium', undefined, 'extra', fog)
    : fixedMatchDefinition(mode, 17, 'medium', map, undefined, fog);
  if (!built.ok) throw Error(built.reason);
  return built.def;
}

it.each(['random', ...listAuthoredMaps('escort').map(m => m.id)])('%s cart travels 10% faster with checkpoints at thirds', map => {
  const def = match('escort', map);
  def.ruleset!.assault!.setupTicks = 1;
  def.tuning.armySize = 1;
  const { sim } = createMatchSimulation(def);
  sim.step(dt);
  const cart = sim.payloads[0]!;
  sim.dots.find(d => d.side === 'A')!.pos = { ...cart.pos };
  for (let i = 0; i < 60; i++) sim.step(dt);
  const travelTicks = Math.round(90 * 60 / 1.1);
  expect(cart.pos).toEqual(payloadPosition(cart.path, 60 / travelTicks));
  expect(cart.checkpoints).toEqual([1, 2].map(n => Math.round(travelTicks * n / 3)));
});

describe.each(modes)('%s opening', mode => {
  it.each(['random', ...listAuthoredMaps(mode).map(m => m.id)])('%s protects both deployments with villages reachable before release', map => {
    const def = match(mode, map);
    const { sim, world } = createMatchSimulation(def);
    const grid = sim.navGridFor('A')!;
    const west = grid.componentAt(sim.getSpawn('A'));
    const east = grid.componentAt(sim.getSpawn('B'));
    expect(east).not.toBe(west);
    expect(regionsOf(def.map!).some(r => r.ground === 'height' && pointInRegion(sim.getSpawn('B'), r))).toBe(true);
    expect(sim.getSpawn('B').x).toBeGreaterThan(world.width * .75);
    expect(sim.getSpawn('A').x).toBeLessThan(30);
    expect(grid.componentAt((sim.capturePoints[0] ?? sim.payloads[0])!.pos)).toBe(mode === 'escort' ? west : east);
    expect(new Set(sim.villages.map(v => grid.componentAt(v.site.pos)))).toEqual(new Set([west, east]));
    expect(sim.getMatchStatus().assault?.setupTicks).toBe(1800);
  });

  it('prevents contact and damage at the fence and releases both sides on the same tick', () => {
    const def = match(mode, 'random', 'hidden');
    const { sim, world } = createMatchSimulation(def);
    const grid = sim.navGridFor('A')!;
    const west = grid.componentAt(sim.getSpawn('A'));
    const east = grid.componentAt(sim.getSpawn('B'));
    expect(west).not.toBe(east);
    const x = def.ruleset!.assault!.barrierX!;
    const a = sim.dots[0]!, b = sim.dots.at(-1)!;
    const y = Array.from({length: world.height - 10}, (_, i) => i + 5).find(y =>
      !sim.navGrid!.isBlockedAt({ x: x - 2, y }) && !sim.navGrid!.isBlockedAt({ x: x + 2, y }))!;
    a.pos = { x: x - a.radius, y };
    b.pos = { x: x + b.radius, y };
    a.target = { ...b.pos };
    b.target = { ...a.pos };
    for (let i = 0; i < 1800; i++) {
      sim.step(dt);
      if (a.pos.x > x - a.radius || b.pos.x < x + b.radius || a.engagement || b.engagement) throw Error('contact during setup');
    }
    expect([a.hp, b.hp]).toEqual([a.maxHp, b.maxHp]);
    expect(sim.payloads[0]?.progress ?? 0).toBe(0);
    expect(sim.capturePoints.every(p => p.owner === 'B')).toBe(true);
    const open = sim.navGridFor('A')!;
    expect(open.componentAt(sim.getSpawn('A'))).toBe(open.componentAt(sim.getSpawn('B')));
    sim.step(dt);
    expect(a.hp).toBeLessThan(a.maxHp);
  });

  it.each(['known', 'hidden'] as const)('both AIs take local villages under %s fog, then play the objective', fog => {
    const def = match(mode, 'random', fog);
    const { sim } = createMatchSimulation(def);
    const session = new LockstepSession({ localPlayer: 'B' });
    const fence = def.ruleset!.assault!.barrierX!;
    const players = ['A', 'B'].map(side => new AiController(side, { objectivesFor: objectivesForDef(def), skirmish: true }));
    for (let tick = 0; tick < 1800; tick++) {
      for (const [i, player] of ['A', 'B'].entries()) {
        const orders = players[i]!.decideSimulation(sim);
        for (const order of orders) {
          const x = order.path.at(-1)!.x;
          expect(player === 'A' ? fence - x : x - fence).toBeGreaterThan(4);
        }
        session.receiveTurn({ tick, player, orders });
      }
      session.advanceOne(sim, dt);
    }
    expect(new Set(sim.villages.map(v => v.owner).filter(Boolean))).toEqual(new Set(['A', 'B']));

    for (let t = 0; t < 1000; t++) {
      if (sim.payloads[0]?.progress || sim.capturePoints.some(p => sim.dots.some(d => d.side === 'A' && Math.hypot(d.pos.x - p.pos.x, d.pos.y - p.pos.y) < p.radius))) return;
      const tick = session.currentTick;
      session.receiveTurn({ tick, player: 'A', orders: players[0]!.decideSimulation(sim) });
      session.receiveTurn({ tick, player: 'B', orders: [] });
      session.advanceOne(sim, dt);
    }
    throw Error('attacking AI stalled');
  });
});

it('the defending AI intercepts a stationary cart away from the attacker spawn', () => {
  const def = match('escort', 'mail-run');
  delete def.tuning.villages;
  def.ruleset!.assault!.setupTicks = 1;
  const { sim } = createMatchSimulation(def);
  sim.step(dt);
  const ai = new AiController('B', { objectivesFor: objectivesForDef(def), skirmish: true, cadence: 1 });
  const orders = ai.decideSimulation(sim);
  expect(orders.length).toBeGreaterThan(0);
  for (const o of orders) expect(o.path.at(-1)!.x).toBeGreaterThan(sim.payloads[0]!.pos.x + 20);
});

it('an AI escort gets full delivery immediately on a field lead with the last defender reserve spent', () => {
  const def = match('escort');
  def.tuning.reinforcementPool = 1;
  def.ruleset!.assault!.setupTicks = 1;
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'B' }),
    new AiController('A', { objectivesFor: objectivesForDef(def), skirmish: true }));
  driver.runFrame(sim, dt, 1);
  sim.dots.find(d => d.side === 'B')!.hp = 0;
  driver.runFrame(sim, dt, 1);
  expect(sim.getMatchStatus().assault?.results).toEqual([{ side: 'A', progress: sim.payloads[0]!.progressTicks, ticks: 1 }]);
});

it.each(['tie', 'unlimited', 'reserves', 'legacy'])('no automatic delivery for %s', condition => {
  const def = match('escort');
  def.tuning.reinforcementPool = condition === 'reserves' ? 2 : 1;
  if (condition === 'unlimited') def.tuning.unlimitedReinforcements = true;
  const rules = def.ruleset!.assault!;
  rules.setupTicks = 1;
  if (condition === 'legacy') delete rules.autoDelivery;
  const { sim } = createMatchSimulation(def);
  sim.step(dt);
  sim.dots.find(d => d.side === 'B')!.hp = 0;
  if (condition === 'tie') sim.dots.find(d => d.side === 'A')!.hp = 0;
  sim.step(dt);
  expect(sim.getMatchStatus().assault?.round).toBe(1);
});

it.each(modes)('%s village companies enter through the same role edges in each half', mode => {
  const def = match(mode);
  const rules = def.ruleset!.assault!;
  rules.setupTicks = 1;
  rules.roundTicks = 12;
  def.tuning.villages!.periodSeconds = 1;
  const { sim, world } = createMatchSimulation(def);
  for (const attacker of ['A', 'B']) {
    sim.step(dt);
    for (const [i, side] of ['A', 'B'].entries()) sim.villages[i]!.owner = side;
    const seen = new Set<number>();
    for (let t = 0; t < 11; t++) {
      sim.step(dt);
      for (const d of sim.dots) {
        if (!sim.isVillager(d.id) || seen.has(d.id)) continue;
        seen.add(d.id);
        expect(d.side === attacker ? d.pos.x < 0 : d.pos.x > world.width).toBe(true);
      }
    }
    expect(seen.size).toBeGreaterThanOrEqual(4);
    sim.step(dt);
  }
});

it('waits for an attacking village company to cross the edge before counting its lead', () => {
  const def = match('escort');
  def.tuning.reinforcementPool = 0;
  def.ruleset!.assault!.setupTicks = 1;
  const { sim } = createMatchSimulation(def);
  sim.step(dt);
  sim.villages[0]!.owner = 'A';
  sim.step(dt);
  expect(sim.getMatchStatus().assault?.round).toBe(1);
  expect(sim.dots.some(d => sim.isVillager(d.id) && d.pos.x < 0)).toBe(true);
  for (let i = 0; i < 120 && sim.getBoardResets() === 0; i++) sim.step(dt);
  expect(sim.getMatchStatus().assault?.results[0]?.progress).toBe(sim.payloads[0]!.progressTicks);
});
