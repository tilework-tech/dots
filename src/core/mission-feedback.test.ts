import { describe, expect, it } from 'vitest';
import { applyMoveOrder } from '../input/order';
import { createDot } from './dot';
import type { Region } from './entities';
import type { Effect, Ruleset } from './ruleset';
import { cloneRuleset } from './ruleset';
import { Simulation } from './simulation';

const region = (id: string, x = 50): Extract<Region, { shape: 'circle' }> => ({ kind: 'region', id, shape: 'circle', pos: { x, y: 50 }, radius: 12 });
const tick = (sim: Simulation, n = 1): void => { for (let i = 0; i < n; i++) sim.step(1 / 60); };
function rules(effects: Effect[]): Ruleset {
  return { timers: [], triggers: [{ id: 'start', when: 'everyTick', conditions: [], effects, once: true, enabled: true }] };
}

describe('mission feedback', () => {
  it('shows a temporary notice independently of the objective, then expires on simulation time', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: rules([
      { kind: 'setObjective', text: 'Save the mill' },
      { kind: 'notify', text: 'Arsonists are out for the church', seconds: 2 },
    ]) });
    tick(sim);
    expect(sim.getNotices().map(n => n.text)).toEqual(['Arsonists are out for the church']);
    expect(sim.getMatchStatus().objective?.text).toBe('Save the mill');
    tick(sim, 121);
    expect(sim.getNotices()).toEqual([]);
  });

  it('keeps a landmark bar at its accumulated burn while the fire is paused', () => {
    const data = rules([{ kind: 'setObjective', text: 'Save the town' }]);
    data.timers = [{ id: 'burn', kind: 'clock', startTicks: 480 }];
    data.triggers.push({ id: 'pause', when: 'everyTick', conditions: [{ kind: 'timerElapsed', ticks: 120 }], effects: [{ kind: 'stopTimer', timerId: 'burn' }], once: true, enabled: true });
    data.hud = { regionTimerBars: [{ regionId: 'mill', timerId: 'burn', label: 'Mill' }] };
    const sim = new Simulation({ reinforcementPool: 0, regions: [region('mill')], ruleset: cloneRuleset(data) });
    tick(sim, 120);
    const bar = sim.getRegionTimerBars()[0]!;
    expect(bar.elapsedSeconds).toBe(2);
    expect(bar.totalSeconds).toBe(8);
    tick(sim, 120);
    expect(sim.getRegionTimerBars()[0]!.elapsedSeconds).toBe(2);
  });

  it('counts living escorts inside the moving ring, excluding the named entity and other roles', () => {
    const sim = new Simulation({ reinforcementPool: 0, ruleset: rules([{ kind: 'setObjective', text: 'Escort', counter: { kind: 'nearEntity', entityId: 'vip', side: 'A', radius: 10, role: 'combatant', target: 2 } }]) });
    sim.addDot(createDot({ id: 1, entityId: 'vip', side: 'A', pos: { x: 50, y: 50 } }));
    sim.addDot(createDot({ id: 2, side: 'A', pos: { x: 55, y: 50 } }));
    sim.addDot(createDot({ id: 3, side: 'A', role: 'civilian', pos: { x: 50, y: 55 } }));
    sim.addDot(createDot({ id: 4, side: 'A', pos: { x: 100, y: 50 } }));
    tick(sim);
    expect(sim.getMatchStatus().objective?.progress).toEqual({ done: 1, target: 2 });
    sim.dots[0]!.pos = { x: 100, y: 50 };
    expect(sim.getMatchStatus().objective?.progress?.done).toBe(1);
  });

  it('announces a dropped flag, but not a flag resting at home or carried', () => {
    const data = rules([]);
    data.triggers = [{ id: 'dropped', when: 'everyTick', conditions: [{ kind: 'flagDropped', entityId: 'plans' }], effects: [{ kind: 'notify', text: 'Pick up the plans' }], once: false, enabled: true }];
    const sim = new Simulation({ reinforcementPool: 0, flags: [{ id: 'plans', home: { x: 50, y: 50 }, side: 'B' }], ruleset: data });
    tick(sim);
    expect(sim.getNotices()).toEqual([]);
    const carrier = sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 50, y: 50 } }));
    tick(sim);
    expect(sim.flags[0]!.carrier).toBe(carrier.id);
    expect(sim.getNotices()).toEqual([]);
    carrier.pos = { x: 70, y: 50 };
    carrier.hp = 0;
    tick(sim);
    expect(sim.getNotices().map(n => n.text)).toEqual(['Pick up the plans']);
  });

  it('shows a new-company marker until its first order, and expires an untouched marker after ten seconds', () => {
    const data = rules([{ kind: 'spawnUnits', side: 'A', regionId: 'reserve', count: 2 }]);
    data.hud = { reserveMarkers: [{ regionId: 'reserve', fromSeconds: 0, untilSeconds: 10 }] };
    const sim = new Simulation({ reinforcementPool: 0, regions: [region('reserve')], ruleset: cloneRuleset(data) });
    tick(sim, 60);
    expect(sim.getReserveMarkers()).toHaveLength(1);
    const positions = sim.dots.map(d => ({ ...d.pos }));
    tick(sim, 60);
    expect(sim.dots.map(d => d.pos)).toEqual(positions);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [sim.dots[0]!.id] }, path: [{ x: 100, y: 50 }] });
    expect(sim.getReserveMarkers()).toEqual([]);
    const untouched = new Simulation({ reinforcementPool: 0, regions: [region('reserve')], ruleset: data });
    tick(untouched, 601);
    expect(untouched.getReserveMarkers()).toEqual([]);
  });

  it('halts a scripted ram without its escort and resumes when two combatants catch up', () => {
    const data = rules([{ kind: 'spawnUnits', side: 'A', regionId: 'start', count: 1, role: 'civilian', route: ['gate'], escort: { side: 'A', radius: 18, atLeast: 2 } }]);
    const sim = new Simulation({ reinforcementPool: 0, regions: [region('start'), region('gate', 150)], ruleset: cloneRuleset(data) });
    tick(sim, 121);
    expect(sim.dots[0]!.pos.x).toBe(50);
    expect(sim.getEscortRings()[0]).toMatchObject({ radius: 18, count: 0, target: 2 });
    sim.addDot(createDot({ id: 10, side: 'A', pos: { x: 50, y: 55 } }));
    sim.addDot(createDot({ id: 11, side: 'A', pos: { x: 50, y: 45 } }));
    tick(sim, 60);
    expect(sim.dots[0]!.pos.x).toBeGreaterThan(50);
    expect(sim.getEscortRings()[0]!.count).toBe(2);
    const stopped = sim.dots[0]!.pos.x;
    sim.dots[1]!.pos.x = sim.dots[2]!.pos.x = -100;
    tick(sim, 60);
    expect(sim.dots[0]!.pos.x).toBe(stopped);
  });
});

it('releases an untouched free reserve after ten seconds but never overrides its first order', () => {
  const data = rules([{ kind: 'spawnUnits', side: 'A', regionId: 'start', count: 1, route: ['gate'], free: true, holdSeconds: 10 }]);
  const make = () => new Simulation({ reinforcementPool: 0, regions: [region('start'), region('gate', 150)], ruleset: cloneRuleset(data) });
  const untouched = make();
  tick(untouched, 540);
  expect(untouched.dots[0]!.pos.x).toBe(50);
  tick(untouched, 240);
  expect(untouched.dots[0]!.pos.x).toBeGreaterThan(60);
  const ordered = make();
  tick(ordered, 60);
  applyMoveOrder(ordered.dots, { owner: 'A', selection: { kind: 'ids', ids: [ordered.dots[0]!.id] }, path: [{ x: 65, y: 50 }] });
  tick(ordered, 1200);
  expect(ordered.dots[0]!.pos.x).toBeCloseTo(65, 0);
});


it('a departure-only ram waits for an escort once, dismisses its waiting ring, and continues after that escort leaves', () => {
  const data = rules([{ kind: 'spawnUnits', side: 'A', regionId: 'start', count: 1, role: 'civilian', route: ['gate'], escort: { side: 'A', radius: 18, atLeast: 1, departureOnly: true } }]);
  const sim = new Simulation({ reinforcementPool: 0, regions: [region('start'), region('gate', 150)], ruleset: cloneRuleset(data) });
  tick(sim, 120);
  const ram = sim.dots.find(d => d.role === 'civilian')!;
  expect(ram.pos.x).toBe(50);
  expect(sim.getEscortRings()).toHaveLength(1);
  const guard = sim.addDot(createDot({ id: 10, side: 'A', pos: { x: 50, y: 55 } }));
  tick(sim);
  expect(ram.pos.x).toBeGreaterThan(50);
  expect(sim.getEscortRings()).toEqual([]);
  const launched = ram.pos.x;
  guard.pos = { x: 0, y: 0 };
  tick(sim, 30);
  expect(ram.pos.x).toBeGreaterThan(launched + 1);
});


it.each(['new route', 'changed escort requirement'] as const)('keeps a repeated ongoing departure launch, but waits again for a %s', change => {
  const escort = { side: 'A', radius: 18, atLeast: 1, departureOnly: true } as const;
  const nextEscort = { ...escort, atLeast: change === 'new route' ? 1 : 2 };
  const data = rules([{ kind: 'spawnUnits', side: 'A', regionId: 'start', count: 1, role: 'civilian', route: ['gate'], escort }]);
  data.triggers.push(
    { id: 'repeat', when: 'everyTick', conditions: [], effects: [{ kind: 'march', side: 'A', regionId: 'start', route: ['gate'], role: 'civilian', escort }], once: false, enabled: true },
    { id: 'next-leg', when: 'everyTick', conditions: [{ kind: 'timerElapsed', ticks: 240 }], effects: [{ kind: 'deactivateTrigger', triggerId: 'repeat' }, { kind: 'march', side: 'A', regionId: 'start', route: [change === 'new route' ? 'next' : 'gate'], role: 'civilian', escort: nextEscort }], once: true, enabled: true },
  );
  const sim = new Simulation({ reinforcementPool: 0, regions: [{ ...region('start'), radius: 500 }, region('gate', 150), region('next', 250)], ruleset: cloneRuleset(data) });
  tick(sim, 120);
  const ram = sim.dots.find(d => d.role === 'civilian')!;
  expect(ram.pos.x).toBe(50);
  expect(sim.getEscortRings()).toHaveLength(1);
  const guard = sim.addDot(createDot({ id: 10, side: 'A', pos: { x: 50, y: 55 } }));
  tick(sim);
  expect(sim.getEscortRings()).toEqual([]);
  const launched = ram.pos.x;
  guard.pos = { x: 0, y: 0 };
  tick(sim, 60);
  expect(ram.pos.x).toBeGreaterThan(launched + 1);
  expect(sim.getEscortRings()).toEqual([]);
  tick(sim, 60);
  expect(sim.getEscortRings()).toHaveLength(1);
  const waiting = ram.pos.x;
  tick(sim, 30);
  expect(ram.pos.x).toBe(waiting);
  guard.pos = { x: ram.pos.x, y: ram.pos.y + 5 };
  const second = change === 'changed escort requirement' ? sim.addDot(createDot({ id: 11, side: 'A', pos: { x: ram.pos.x, y: ram.pos.y - 5 } })) : undefined;
  tick(sim);
  expect(sim.getEscortRings()).toEqual([]);
  guard.pos = { x: 0, y: 0 };
  if (second !== undefined) second.pos = { x: 0, y: 0 };
  tick(sim, 30);
  expect(ram.pos.x).toBeGreaterThan(waiting + 1);
});
