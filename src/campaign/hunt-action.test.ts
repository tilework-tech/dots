import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { Dot, Vec2 } from '../core';
import { applyMoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { FogField } from '../render/fog';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';

const DT = 1 / 60;
const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Seconds of sim time a noisy novice may take to reach the scouts through the four lessons. */
const LESSON_CONTACT_SECONDS = 35;

/**
 * Only the lesson orders, played by a noisy novice: one order per order line (two for the
 * two-sided attack), each 1.5-4 s of sim time after the line appears (the pause itself is
 * no sim time), aimed within 4 units of the ring or scout. `stalled` names the last line
 * reached when the novice never makes contact.
 */
function noviceOpening(player: number): { contact: number | null; visible: number | null; gestures: string[]; stalled: string } {
  const scenario = getScenario('hunt')!;
  const definition = scenarioMatchDefinition(scenario, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  const fog = new FogField({ world: scenario.map.bounds, localTeam: 'A' });
  const party = sim.dots.filter(d => d.entityId?.startsWith('hunter-'));
  const point = (id: string): Vec2 => ({ ...sim.regions.find(r => r.id === id)!.pos });
  let seed = 1973 + player;
  const random = (): number => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
  const noisy = (p: Vec2): Vec2 => ({ x: p.x + random() * 8 - 4, y: p.y + random() * 8 - 4 });
  const delay = (): number => Math.ceil((1.5 + random() * 2.5) * 60);
  const pending: { due: number; gesture: string; pick: () => Dot[] | 'all'; target: () => Vec2 }[] = [];
  const living = (ds: Dot[]): Dot[] => ds.filter(d => sim.dots.includes(d));
  const inRing = (id: string, r: number): Dot[] => living(party).filter(d => distance(d.pos, point(id)) <= r);
  const scout = (i: number): Vec2 => ({ ...(sim.dots.filter(d => d.entityId?.startsWith('scout-'))[i] ?? sim.dots.find(d => d.entityId?.startsWith('scout-'))!).pos });
  let line = '';
  let contact: number | null = null, visible: number | null = null;
  const gestures: string[] = [];
  for (let tick = 0; tick < 90 * 60 && contact === null; tick++) {
    fog.update(sim.dots, sim.capturePoints, sim.regions);
    const current = sim.getMatchStatus().objective?.text ?? '';
    if (current !== line) {
      line = current;
      if (/^Hold on the hunters by Tam/i.test(line)) pending.push({ due: tick + delay(), gesture: 'hold', pick: () => party.filter(d => /^hunter-[456]$/.test(d.entityId ?? '')), target: () => noisy(point('mark-east')) });
      else if (/other hunters/.test(line)) pending.push({ due: tick + delay(), gesture: 'split', pick: () => party.filter(d => /^hunter-[123]$/.test(d.entityId ?? '')), target: () => noisy(point('mark-west')) });
      else if (/onto the scouts/.test(line)) {
        const first = tick + delay();
        pending.push({ due: first, gesture: 'pincer', pick: () => inRing('mark-west', 14), target: () => noisy(scout(0)) });
        pending.push({ due: first + delay(), gesture: 'pincer', pick: () => inRing('mark-east', 14), target: () => noisy(scout(1)) });
      }
    }
    for (const item of pending.filter(p => p.due === tick)) {
      const picked = item.pick();
      driver.queueOrder({ owner: 'A', selection: picked === 'all' ? { kind: 'all' } : { kind: 'ids', ids: picked.map(d => d.id) }, path: [item.target()] });
      gestures.push(item.gesture);
    }
    driver.runFrame(sim, DT, 1);
    const enemies = sim.dots.filter(d => d.side === 'B' && d.role !== 'civilian');
    if (visible === null && enemies.some(d => fog.shouldRender(d))) visible = sim.getElapsed();
    if (enemies.some(e => e.hp < e.maxHp && party.some(a => sim.dots.includes(a) && distance(a.pos, e.pos) < 5))) contact = sim.getElapsed();
  }
  return { contact, visible, gestures, stalled: contact === null ? line : '' };
}

describe('Hunt scripted controls lesson', { timeout: 120_000 }, () => {
  it.each(Array.from({ length: 10 }, (_, player) => player))('takes noisy novice %i through hold-and-drag, a split and a two-sided attack to the scouts', player => {
    const opening = noviceOpening(player);
    expect(opening.stalled).toBe('');
    expect(opening.gestures.slice(0, 3)).toEqual(['hold', 'split', 'pincer']);
    expect(opening.visible).not.toBeNull();
    expect(opening.contact!).toBeLessThanOrEqual(LESSON_CONTACT_SECONDS);
  });
});


describe('Hunt courier stake', () => {
  it('counts the two couriers openly and ends when both reports are lost even with hunters surviving', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('hunt')!, 3, 'medium'));
    sim.step(DT);
    const tam = sim.dots.find(d => d.entityId === 'tam');
    expect(tam).toBeDefined();
    const objective = sim.getMatchStatus().objective!;
    expect([objective.progress, ...(objective.also ?? [])].some(c => c?.label === 'reports lost' && c.target === 2)).toBe(true);
    tam!.hp = -1000;
    sim.step(DT);
    expect(sim.getLostCount('A', 'civilian')).toBe(1);
    expect(sim.getMatchResult()).toBeNull();
    const runner = sim.dots.find(d => d.entityId === 'runner');
    expect(runner).toBeDefined();
    runner!.hp = -1000;
    sim.step(DT);
    expect(sim.getLostCount('A', 'civilian')).toBe(2);
    expect(sim.dots.some(d => d.side === 'A' && d.role !== 'civilian')).toBe(true);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'reportLost' });
  });
});


it('lets the surviving runner reveal the host and deliver the report after Tam falls', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('hunt')!, 3, 'medium'));
  sim.step(DT);
  const runner = sim.dots.find(d => d.entityId === 'runner');
  expect(runner).toBeDefined();
  sim.dots.find(d => d.entityId === 'tam')!.hp = -1000;
  for (const scout of sim.dots.filter(d => d.entityId?.startsWith('scout-'))) scout.hp = -1000;
  sim.step(DT);
  const lookout = sim.regions.find(r => r.id === 'lookout')!.pos;
  runner!.pos = { ...lookout };
  const hunter = sim.dots.find(d => d.entityId === 'hunter-1')!;
  hunter.pos = { ...lookout };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [hunter.id, runner!.id] }, path: [{ ...lookout }] }, sim.navGrid);
  sim.step(DT);
  for (let tick = 0; tick < 9 * 60; tick++) sim.step(DT);
  expect(sim.getMatchResult()).toBeNull();
  expect(sim.regions.find(r => r.id === 'outpost')!.marked).toBe(true);
  const home = sim.regions.find(r => r.id === 'outpost')!.pos;
  runner!.pos = { ...home };
  hunter.pos = { ...home };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [hunter.id, runner!.id] }, path: [{ ...home }] }, sim.navGrid);
  sim.step(DT);
  expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'warned' });
});


it('shows the report work at the lookout and pauses it when both couriers leave', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('hunt')!, 3, 'medium'));
  sim.step(DT);
  for (const scout of sim.dots.filter(d => d.entityId?.startsWith('scout-'))) scout.hp = -1000;
  sim.step(DT);
  const lookout = sim.regions.find(r => r.id === 'lookout')!.pos;
  const reporters = sim.dots.filter(d => d.role === 'civilian' && d.side === 'A');
  expect(reporters).toHaveLength(2);
  for (const reporter of reporters) reporter.pos = { ...lookout };
  const bodyguards = sim.dots.filter(d => d.entityId?.startsWith('hunter-'));
  for (const hunter of bodyguards) hunter.pos = { ...lookout };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [...bodyguards, ...reporters].map(d => d.id) }, path: [{ ...lookout }] }, sim.navGrid);
  sim.step(DT);
  const work = (): number => sim.getMatchStatus().objective!.progress!.done;
  expect(sim.getMatchStatus().objective!.progress?.label).toBe('report');
  expect(sim.getMatchStatus().objective!.progress?.target).toBe(8);
  for (let i = 0; i < 2 * 60; i++) sim.step(DT);
  const before = work();
  expect(before).toBeGreaterThanOrEqual(1);
  for (const reporter of reporters) reporter.pos = { x: lookout.x - 20, y: lookout.y };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: reporters.map(d => d.id) }, path: [{ x: lookout.x - 20, y: lookout.y }] }, sim.navGrid);
  sim.step(DT);
  const paused = work();
  for (let i = 0; i < 2 * 60; i++) sim.step(DT);
  expect(work()).toBe(paused);
  expect(sim.regions.find(r => r.id === 'lookout')!.marked).toBe(true);
  for (const reporter of reporters) reporter.pos = { ...lookout };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: reporters.map(d => d.id) }, path: [{ ...lookout }] }, sim.navGrid);
  for (let i = 0; i < 7 * 60 && sim.getMatchResult() === null; i++) sim.step(DT);
  expect(sim.regions.find(r => r.id === 'outpost')!.marked).toBe(true);
});


it('requires both surviving couriers at the lookout rather than winning with a copy parked at home', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('hunt')!, 3, 'medium'));
  sim.step(DT);
  for (const scout of sim.dots.filter(d => d.entityId?.startsWith('scout-'))) scout.hp = -1000;
  sim.step(DT);
  const home = sim.regions.find(r => r.id === 'outpost')!.pos;
  const lookout = sim.regions.find(r => r.id === 'lookout')!.pos;
  sim.dots.find(d => d.entityId === 'tam')!.pos = { ...home };
  sim.dots.find(d => d.entityId === 'runner')!.pos = { ...lookout };
  const hunter = sim.dots.find(d => d.entityId === 'hunter-1')!;
  hunter.pos = { ...lookout };
  const guard = sim.dots.find(d => d.entityId === 'garrison-1')!;
  guard.pos = { ...home };
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [hunter.id, sim.dots.find(d => d.entityId === 'runner')!.id] }, path: [{ ...lookout }] }, sim.navGrid);
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [guard.id, sim.dots.find(d => d.entityId === 'tam')!.id] }, path: [{ ...home }] }, sim.navGrid);
  for (let tick = 0; tick < 9 * 60 && sim.getMatchResult() === null; tick++) sim.step(DT);
  expect(sim.getMatchResult()).toBeNull();
  expect(sim.regions.find(r => r.id === 'lookout')!.marked).toBe(true);
});
