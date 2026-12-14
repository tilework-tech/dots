/**
 * Which campaign characters walk with their escort when the player moves only the troops round
 * them (an area grab leaves civilians behind), and which stay where they are.
 */
import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import type { Dot, Simulation, Vec2 } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { getScenario } from './catalogue';
import { cloneMatchDefinition } from '../core/matchdef';
import { scenarioMatchDefinition } from './scenario';

const DT = 1 / 60;
const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);
const step = (sim: Simulation, seconds: number): void => {
  for (let i = 0; i < Math.round(seconds * 60); i++) sim.step(DT);
};
const launch = (id: string): Simulation => createMatchSimulation(scenarioMatchDefinition(getScenario(id)!, 1, 'easy')).sim;
const byEntity = (sim: Simulation, id: string): Dot => sim.dots.find((d) => d.entityId === id)!;
const idsOf = (sim: Simulation, prefix: string, from: number, to: number): number[] =>
  Array.from({ length: to - from + 1 }, (_, i) => byEntity(sim, `${prefix}${from + i}`).id);
const orderIds = (sim: Simulation, ids: number[], to: Vec2): void => {
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids }, path: [to] }, sim.navGrid);
};

describe('escorted characters in the campaign', () => {
  it('Corran: Hale goes west with the troops round him when only the troops are ordered', () => {
    const sim = launch('corran');
    step(sim, 1.5);
    const start = { ...byEntity(sim, 'marshal').pos };
    orderIds(sim, idsOf(sim, 'escort-', 1, 24), { x: start.x - 60, y: start.y });

    step(sim, 6);

    const hale = byEntity(sim, 'marshal');
    expect(hale.pos.x).toBeLessThan(start.x - 30);
    const guards = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && dist(d.pos, hale.pos) <= 10);
    expect(guards.length).toBeGreaterThanOrEqual(2);
  });

  it('Corran: Hale keeps two of the troops beside him all the way when both companies are dragged off toward the north causeway', () => {
    const sim = launch('corran');
    step(sim, 1.5);
    const to = { x: 290, y: 66 };
    orderIds(sim, idsOf(sim, 'escort-', 1, 12), to);
    orderIds(sim, idsOf(sim, 'escort-', 13, 24), to);

    for (let t = 0; t < 8; t++) {
      step(sim, 1);
      const hale = byEntity(sim, 'marshal');
      const guards = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.hp > 0 && dist(d.pos, hale.pos) <= 10);
      expect(guards.length, `at ${t + 1} s`).toBeGreaterThanOrEqual(2);
    }
    expect(dist(byEntity(sim, 'marshal').pos, to)).toBeLessThan(25);
  });

  it('Corran: Hale keeps two of the troops beside him when a full ring takes the whole escort along a drawn stroke', () => {
    const sim = launch('corran');
    step(sim, 5);
    const press = { ...byEntity(sim, 'escort-4').pos };
    const to = { x: 290, y: 66 };
    const stroke = Array.from({ length: 17 }, (_, i) => ({ x: press.x + ((to.x - press.x) * i) / 16, y: press.y + ((to.y - press.y) * i) / 16 }));
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: idsOf(sim, 'escort-', 1, 24) }, path: stroke }, sim.navGrid);

    for (let t = 0; t < 8; t++) {
      step(sim, 1);
      const hale = byEntity(sim, 'marshal');
      const guards = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.hp > 0 && dist(d.pos, hale.pos) <= 10);
      expect(guards.length, `at ${t + 1} s`).toBeGreaterThanOrEqual(2);
    }
    expect(dist(byEntity(sim, 'marshal').pos, to)).toBeLessThan(25);
  });

  it('Corran: a recorded match replays Hale keeping with his troops, as it was played', () => {
    const recorded = JSON.parse(JSON.stringify(cloneMatchDefinition(scenarioMatchDefinition(getScenario('corran')!, 1, 'easy'))));
    const sim = createMatchSimulation(recorded).sim;
    step(sim, 1.5);
    const start = { ...byEntity(sim, 'marshal').pos };
    orderIds(sim, idsOf(sim, 'escort-', 1, 24), { x: start.x - 60, y: start.y });

    step(sim, 6);

    expect(byEntity(sim, 'marshal').pos.x).toBeLessThan(start.x - 30);
  });

  it('Corran: Hale sent on his own still goes where he is sent', () => {
    const sim = launch('corran');
    step(sim, 1.5);
    const start = { ...byEntity(sim, 'marshal').pos };
    const to = { x: start.x - 40, y: start.y };
    orderIds(sim, [byEntity(sim, 'marshal').id], to);

    step(sim, 6);

    expect(dist(byEntity(sim, 'marshal').pos, to)).toBeLessThan(4);
  });

  it('the Hunt: once the scouts fall, Tam and the runner go with the hunters when only the hunters are ordered', () => {
    const sim = launch('hunt');
    const patrol = { ...(getScenario('hunt')!.map.entities.find((e) => e.id === 'patrol') as { pos: Vec2 }).pos };
    const hunters = idsOf(sim, 'hunter-', 1, 6);
    sim.step(DT);
    orderIds(sim, hunters, patrol);
    for (const scout of sim.dots.filter((d) => d.entityId?.startsWith('scout-'))) scout.hp = -1000;
    step(sim, 12);
    const tam = { ...byEntity(sim, 'tam').pos };
    const runner = { ...byEntity(sim, 'runner').pos };
    orderIds(sim, hunters, { x: patrol.x - 50, y: patrol.y });

    step(sim, 6);

    expect(byEntity(sim, 'tam').pos.x).toBeLessThan(tam.x - 30);
    expect(byEntity(sim, 'runner').pos.x).toBeLessThan(runner.x - 30);
  });

  it('the Hunt: before the scouts fall, Tam and the runner stay at the camp while the hunters go after them', () => {
    const sim = launch('hunt');
    const tam = { ...byEntity(sim, 'tam').pos };
    const runner = { ...byEntity(sim, 'runner').pos };
    sim.step(DT);
    orderIds(sim, idsOf(sim, 'hunter-', 4, 6), { x: tam.x - 40, y: tam.y });

    step(sim, 6);

    expect(dist(byEntity(sim, 'tam').pos, tam)).toBeLessThan(3);
    expect(dist(byEntity(sim, 'runner').pos, runner)).toBeLessThan(3);
  });

  it('Gullhaven: the refugees stay put when troops come by them and march on', () => {
    const sim = launch('harbor');
    const before = idsOf(sim, 'refugee-', 1, 12).map((id) => ({ id, at: { ...sim.dots.find((d) => d.id === id)!.pos } }));
    const company = idsOf(sim, 'quay-company-', 1, 12);
    orderIds(sim, company, { x: 136, y: 146 });
    step(sim, 6);
    orderIds(sim, company, { x: 230, y: 130 });

    step(sim, 6);

    const alive = before.flatMap(({ id, at }) => {
      const refugee = sim.dots.find((d) => d.id === id && d.hp > 0);
      return refugee === undefined ? [] : [{ refugee, at }];
    });
    expect(alive.length).toBeGreaterThanOrEqual(10);
    for (const { refugee, at } of alive) expect(dist(refugee.pos, at)).toBeLessThan(6);
  });
});
