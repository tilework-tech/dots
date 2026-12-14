import { describe, expect, it } from 'vitest';
import { createDot } from './dot';
import { Simulation } from './simulation';
import { cloneRuleset, type Effect, type Ruleset } from './ruleset';
import type { Region } from './entities';
const DT = 1 / 60;
const regions: Region[] = [
  { kind: 'region', id: 'camp', shape: 'circle', pos: { x: 10, y: 50 }, radius: 2 },
  { kind: 'region', id: 'north', shape: 'circle', pos: { x: 100, y: 15 }, radius: 14 },
  { kind: 'region', id: 'south', shape: 'circle', pos: { x: 100, y: 85 }, radius: 14 },
];
const options = [{ watch: 'north', route: ['north'] }, { watch: 'south', route: ['south'] }];
const wave = (): Extract<Effect, {kind: 'spawnUnits'}> => ({ kind: 'spawnUnits', side: 'B', count: 1, regionId: 'camp', routeOptions: options });
const shell = (warnTicks = 180, ticks = 120): Extract<Effect, {kind: 'bombard'}> => ({ kind: 'bombard', side: 'A', regionIds: ['north', 'south'], dps: 1, warnTicks, ticks });
const rules = (effect: Effect): Ruleset => ({ timers: [], triggers: [{ id: 'pressure', when: 'everyTick', conditions: [], effects: [effect], once: true, enabled: true }] });
const step = (sim: Simulation, ticks: number): void => { for (let i = 0; i < ticks; i++)
  sim.step(DT); };
const soldier = (id: number, x: number, y: number, side = 'A') => createDot({ id, side, pos: { x, y } });
const game = (effect: Effect) => new Simulation({ reinforcementPool: { A: 0, B: 0 }, regions, ruleset: rules(effect), regenDelay: 100 });
describe('campaign pressure routes', () => {
  it('sends a wave toward the less defended approach', () => {
    const sim = game(wave());
    sim.addDot(soldier(1, 100, 15));
    step(sim, 240);
    expect(sim.dots.find(d => d.side === 'B')!.pos.y).toBeGreaterThan(58);
  });
  it('sends a camp guard along the weaker approach when it sorties', () => {
    const sim = game({ kind: 'march', side: 'B', regionId: 'camp', routeOptions: options });
    sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 10, y: 50 }, digIn: 6 }));
    sim.addDot(soldier(2, 100, 15));
    step(sim, 240);
    expect(sim.dots.find(d => d.side === 'B')!.pos.y).toBeGreaterThan(58);
  });
  it('uses authored order to break an equal-defense tie', () => {
    const sim = game(wave());
    step(sim, 240);
    expect(sim.dots[0]!.pos.y).toBeLessThan(42);
  });
  it('reassesses player positions for each new wave', () => {
    const effect = wave();
    const definition = rules(effect);
    definition.triggers.push({ id: 'second', when: 'everyTick', conditions: [{ kind: 'timerElapsed', ticks: 420 }], effects: [effect], once: true, enabled: true });
    const sim = new Simulation({ reinforcementPool: { A: 0, B: 0 }, regions, ruleset: definition });
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 100, y: 15 }, target: { x: 100, y: 85 } }));
    step(sim, 600);
    const enemies = sim.dots.filter(d => d.side === 'B').sort((a, b) => a.id - b.id);
    expect(enemies).toHaveLength(2);
    expect(enemies[0]!.pos.y).toBeGreaterThan(50);
    expect(enemies[1]!.pos.y).toBeLessThan(45);
  });
  it('owns the route choice snapshot independently of later authoring edits', () => {
    const choices = options.map(o => ({ watch: o.watch, route: [...o.route] }));
    const snapshot = cloneRuleset(rules({ ...wave(), routeOptions: choices }));
    const sim = game(snapshot.triggers[0]!.effects[0]!);
    choices[0]!.route[0] = 'south';
    step(sim, 240);
    expect(sim.dots[0]!.pos.y).toBeLessThan(42);
  });
});
describe('campaign hunting routes', () => {
  it('sends a patrol toward the most defended clearing when authored to hunt a company', () => {
    const sim = game({ ...wave(), routeChoice: 'most-defended' });
    sim.addDot(soldier(1, 100, 15));
    sim.addDot(soldier(2, 97, 85));
    sim.addDot(soldier(3, 103, 85));
    step(sim, 240);
    expect(sim.dots.find(d => d.side === 'B')!.pos.y).toBeGreaterThan(58);
  });

  it('sorties toward the larger company and preserves the choice through a rules snapshot', () => {
    const effect = { kind: 'march' as const, side: 'B', regionId: 'camp', routeOptions: options, routeChoice: 'most-defended' as const };
    const snapshot = cloneRuleset(JSON.parse(JSON.stringify(rules(effect))));
    const sim = game(snapshot.triggers[0]!.effects[0]!);
    sim.addDot(createDot({ id: 1, side: 'B', pos: { x: 10, y: 50 }, digIn: 6 }));
    sim.addDot(soldier(2, 97, 15));
    sim.addDot(soldier(3, 103, 15));
    sim.addDot(soldier(4, 100, 85));
    step(sim, 240);
    expect(sim.dots.find(d => d.side === 'B')!.pos.y).toBeLessThan(42);
  });

  it('keeps hunting-route ties in authored order', () => {
    const sim = game({ ...wave(), routeOptions: [...options].reverse(), routeChoice: 'most-defended' });
    sim.addDot(soldier(1, 100, 15));
    sim.addDot(soldier(2, 100, 85));
    step(sim, 240);
    expect(sim.dots.find(d => d.side === 'B')!.pos.y).toBeGreaterThan(58);
  });
});

describe('telegraphed campaign bombardment', () => {
  it('gives the full warning before damaging the most crowded region', () => {
    const sim = game(shell());
    sim.addDot(soldier(1, 96, 15));
    sim.addDot(soldier(2, 104, 15));
    sim.addDot(soldier(3, 100, 85));
    step(sim, 181);
    expect(sim.dots.map(d => d.hp)).toEqual([7, 7, 7]);
    step(sim, 60);
    expect(sim.dots[0]!.hp).toBeCloseTo(6, 8);
    expect(sim.dots[1]!.hp).toBeCloseTo(6, 8);
    expect(sim.dots[2]!.hp).toBe(7);
  });
  it('lets a warned group escape and leaves the aim fixed', () => {
    const sim = game(shell());
    sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 96, y: 15 }, target: { x: 150, y: 15 } }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: { x: 104, y: 15 }, target: { x: 155, y: 15 } }));
    sim.addDot(soldier(3, 100, 85));
    step(sim, 301);
    expect(sim.dots.map(d => d.hp)).toEqual([7, 7, 7]);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(125);
  });
  it('stops after its stated damage window and never damages the other side', () => {
    const sim = game(shell(60, 60));
    sim.addDot(soldier(1, 100, 15));
    sim.addDot(soldier(2, 90, 15, 'B'));
    step(sim, 121);
    expect(sim.dots[0]!.hp).toBeCloseTo(6, 8);
    step(sim, 180);
    expect(sim.dots[0]!.hp).toBeCloseTo(6, 8);
    expect(sim.dots[1]!.hp).toBe(7);
  });
  it('records bombardment casualties through the usual player loss counter', () => {
    const sim = game(shell(60, 480));
    sim.addDot(soldier(1, 100, 15));
    step(sim, 541);
    expect(sim.getLostCount('A')).toBe(1);
    expect(sim.dots).toHaveLength(0);
  });
});
describe('bombardment warnings and region boundaries', () => {
  it('publishes a warning immediately, changes to impact after the safe interval, then clears it', () => {
    const sim = game(shell());
    sim.addDot(soldier(1, 100, 15));
    step(sim, 1);
    expect(sim.getBombardments().map(b => [b.regionId, b.warningTicks > 0])).toEqual([['north', true]]);
    step(sim, 180);
    expect(sim.dots[0]!.hp).toBe(7);
    expect(sim.getBombardments().map(b => [b.regionId, b.warningTicks > 0])).toEqual([['north', false]]);
    step(sim, 120);
    expect(sim.dots[0]!.hp).toBeCloseTo(5, 8);
    expect(sim.getBombardments()).toEqual([]);
  });
  it('breaks a bombardment tie by authored region order', () => {
    const sim = game(shell(60, 60));
    sim.addDot(soldier(1, 100, 15));
    sim.addDot(soldier(2, 100, 85));
    step(sim, 121);
    expect(sim.dots.map(d => d.hp)).toEqual([expect.closeTo(6, 8), 7]);
  });
  it('counts player civilians in route defense while ignoring enemy and neutral dots', () => {
    const sim = game(wave());
    sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', pos: { x: 100, y: 15 } }));
    sim.addDot(soldier(2, 95, 85, 'B'));
    sim.addDot(soldier(3, 105, 85, 'neutral'));
    step(sim, 240);
    const fresh = sim.dots.filter(d => d.side === 'B').sort((a, b) => b.id - a.id)[0]!;
    expect(fresh.pos.y).toBeGreaterThan(58);
  });
  it('applies damage inside a rectangular target without reaching past its edge', () => {
    const box: Region = { kind: 'region', id: 'north', shape: 'rect', pos: { x: 100, y: 15 }, width: 20, height: 20 };
    const sim = new Simulation({ reinforcementPool: 0, regions: [regions[0]!, box, regions[2]!], ruleset: rules(shell(60, 60)), regenDelay: 100 });
    sim.addDot(soldier(1, 109.5, 15));
    sim.addDot(soldier(2, 112.5, 15));
    sim.addDot(soldier(3, 95, 15, 'B'));
    step(sim, 121);
    expect(sim.dots[0]!.hp).toBeCloseTo(6, 8);
    expect(sim.dots[1]!.hp).toBe(7);
    expect(sim.dots[2]!.hp).toBe(7);
  });
});

it('records a lethal shell before zero-delay regeneration can revive its victim', () => {
  const sim = new Simulation({ reinforcementPool: 0, regions, ruleset: rules(shell(1, 1)), regenDelay: 0, regenPerSecond: 0.5 });
  sim.addDot(soldier(1, 100, 15));
  step(sim, 2);
  sim.dots[0]!.hp = 0.01;
  step(sim, 1);
  expect(sim.getLostCount('A')).toBe(1);
  expect(sim.dots).toHaveLength(0);
});

it('halts wounded civilians while bombardment keeps hitting them', () => {
  const sim = game(shell(1, 60));
  sim.addDot(createDot({ id: 1, side: 'A', role: 'civilian', wounded: true, pos: { x: 100, y: 15 }, target: { x: 150, y: 15 } }));
  step(sim, 2);
  const before = sim.dots[0]!.pos.x;
  step(sim, 12);
  expect(sim.dots[0]!.hp).toBeLessThan(7);
  expect(sim.dots[0]!.pos.x - before).toBeLessThan(0.12);
});
