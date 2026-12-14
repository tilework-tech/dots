import { describe, expect, it } from 'vitest';
import type { MapScenery } from '../core/map';
import { trainCars } from './trains';

type Train = Extract<MapScenery, { kind: 'train' }>;

/** A 200-long straight track run in 10 s (20 units a second): two trains, at 2 s and 22 s of the timer's run. */
const STRAIGHT: Train = {
  kind: 'train',
  points: [{ x: 0, y: 50 }, { x: 200, y: 50 }],
  timerId: 'line',
  firstSeconds: 2,
  everySeconds: 20,
  count: 2,
  travelSeconds: 10,
};
const at = (seconds: number) => seconds * 60;

describe('trainCars', () => {
  it('puts the engine where the timer’s run has brought it along its track, the wagons following behind', () => {
    const cars = trainCars(STRAIGHT, at(4));

    const engine = cars.find((c) => c.engine)!;
    expect(engine.pos.x).toBeGreaterThan(30);
    expect(engine.pos.x).toBeLessThanOrEqual(40);
    expect(engine.pos.y).toBeCloseTo(50);
    const wagons = cars.filter((c) => !c.engine);
    expect(wagons.length).toBeGreaterThan(0);
    for (const w of wagons) {
      expect(w.pos.x).toBeLessThan(engine.pos.x);
      expect(w.pos.y).toBeCloseTo(50);
    }
  });

  it('has nothing on the track before the first train, between trains, or after the last', () => {
    expect(trainCars(STRAIGHT, at(1))).toEqual([]);
    expect(trainCars(STRAIGHT, at(17))).toEqual([]);
    expect(trainCars(STRAIGHT, at(60))).toEqual([]);
    expect(trainCars(STRAIGHT, at(24)).filter((c) => c.engine)).toHaveLength(1);
  });

  it('turns each car to follow the bends of the track', () => {
    const bend: Train = { ...STRAIGHT, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], travelSeconds: 10 };

    const engine = trainCars(bend, at(2 + 6.5)).find((c) => c.engine)!;

    expect(engine.pos.x).toBeCloseTo(100);
    expect(engine.pos.y).toBeGreaterThan(15);
    expect(engine.axis.x).toBeCloseTo(0);
    expect(Math.abs(engine.axis.y)).toBeCloseTo(1);
  });

  it('runs a boat as a single hull, standing at the end of its course for its dwell', () => {
    const ferry: Train = { ...STRAIGHT, count: 1, dwellSeconds: 6, vehicle: 'boat' };

    const sailing = trainCars(ferry, at(2 + 5));
    expect(sailing).toHaveLength(1);
    expect(sailing[0]!.pos.x).toBeGreaterThan(80);
    expect(sailing[0]!.pos.x).toBeLessThan(100);
    const moored = trainCars(ferry, at(2 + 10 + 3));
    expect(moored).toHaveLength(1);
    expect(moored[0]!.pos.x).toBeGreaterThan(180);
    expect(moored[0]!.pos.x).toBeLessThan(200);
    expect(trainCars(ferry, at(2 + 10 + 7))).toEqual([]);
  });

  it('stands a train at the end of its track for its dwell, then takes it away', () => {
    const terminal: Train = { ...STRAIGHT, count: 1, dwellSeconds: 6 };

    const arrived = trainCars(terminal, at(2 + 10 + 3));
    const engine = arrived.find((c) => c.engine)!;
    expect(engine.pos.x).toBeGreaterThan(180);
    expect(engine.pos.x).toBeLessThanOrEqual(200);
    expect(trainCars(terminal, at(2 + 10 + 7))).toEqual([]);
  });
});
