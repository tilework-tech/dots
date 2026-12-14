/**
 * Where a timetabled train's cars stand on their track at a moment of the timer's run —
 * a pure function of the run's ticks, so the train is drawn alike in every frame, replay
 * and peer, and halts on the track while its timer is stopped.
 */

import type { MapScenery } from '../core/map';
import type { Vec2 } from '../core/vec2';

export type TrainScenery = Extract<MapScenery, { kind: 'train' }>;

/** One car on the track (or a boat's hull on its course): its centre, the unit direction it faces, and whether it leads. */
export interface TrainCar {
  pos: Vec2;
  axis: Vec2;
  engine: boolean;
}

/** World-unit length of a car, and of the gap between cars. */
export const CAR_LENGTH = 8;
const CAR_GAP = 1.5;
/** Wagons behind the engine. */
const WAGONS = 3;
const CONSIST_LENGTH = (WAGONS + 1) * CAR_LENGTH + WAGONS * CAR_GAP;
/** World-unit length of a boat's hull: a boat is one hull, with nothing behind it. */
export const BOAT_LENGTH = 14;

/** The point `s` along a polyline (clamped to its ends), given each vertex's distance from the start. */
function pointAt(points: readonly Vec2[], cumulative: readonly number[], s: number): Vec2 {
  const total = cumulative[cumulative.length - 1]!;
  const d = Math.max(0, Math.min(total, s));
  let i = 1;
  while (i < points.length - 1 && cumulative[i]! < d) i++;
  const a = points[i - 1]!;
  const b = points[i]!;
  const span = cumulative[i]! - cumulative[i - 1]!;
  const t = span > 0 ? (d - cumulative[i - 1]!) / span : 0;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * The cars of every train of the timetable that is on its track after its timer has run
 * `runTicks` (60 a second): each train leaves the first point when its time comes and runs
 * the track end to end in `travelSeconds`, engine first — off the end, or, with
 * `dwellSeconds`, to a stand at the end for that long. A car is drawn while its centre
 * is on the track; each faces along the track between its own ends, so it turns through a bend.
 * A boat (`vehicle: 'boat'`) is a single hull of `BOAT_LENGTH`.
 */
export function trainCars(train: TrainScenery, runTicks: number): TrainCar[] {
  const cumulative = [0];
  for (let i = 1; i < train.points.length; i++) {
    const a = train.points[i - 1]!;
    const b = train.points[i]!;
    cumulative.push(cumulative[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = cumulative[cumulative.length - 1]!;
  const speed = total / train.travelSeconds;
  const boat = train.vehicle === 'boat';
  const carLength = boat ? BOAT_LENGTH : CAR_LENGTH;
  const wagons = boat ? 0 : WAGONS;
  const consistLength = boat ? BOAT_LENGTH : CONSIST_LENGTH;
  const cars: TrainCar[] = [];
  for (let k = 0; k < train.count; k++) {
    const since = runTicks / 60 - (train.firstSeconds + k * train.everySeconds);
    const dwell = train.dwellSeconds;
    if (dwell !== undefined && since >= train.travelSeconds + dwell) continue;
    // A train that dwells stops with its engine at the end of the track; one that does not runs off it.
    const front = dwell === undefined ? since * speed : Math.min(since * speed, total);
    if (front < 0 || front - consistLength > total) continue;
    for (let i = 0; i <= wagons; i++) {
      const s = front - i * (carLength + CAR_GAP) - carLength / 2;
      if (s < 0 || s > total) continue;
      const ahead = pointAt(train.points, cumulative, s + carLength / 2);
      const behind = pointAt(train.points, cumulative, s - carLength / 2);
      const length = Math.hypot(ahead.x - behind.x, ahead.y - behind.y);
      const axis = length > 0 ? { x: (ahead.x - behind.x) / length, y: (ahead.y - behind.y) / length } : { x: 1, y: 0 };
      cars.push({ pos: pointAt(train.points, cumulative, s), axis, engine: i === 0 });
    }
  }
  return cars;
}
