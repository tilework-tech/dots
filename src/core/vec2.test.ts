import { describe, expect, it } from 'vitest';
import {
  add,
  distance,
  length,
  limit,
  normalize,
  scale,
  sub,
  vec,
} from './vec2';

describe('vec2', () => {
  it('length returns the magnitude of a vector', () => {
    expect(length(vec(3, 4))).toBeCloseTo(5, 10);
    expect(length(vec(0, 0))).toBe(0);
  });

  it('distance returns the magnitude of the separation between two points', () => {
    expect(distance(vec(1, 2), vec(4, 6))).toBeCloseTo(5, 10);
  });

  it('normalize returns a unit-length vector in the same direction', () => {
    const n = normalize(vec(0, 5));
    expect(length(n)).toBeCloseTo(1, 10);
    expect(n.x).toBeCloseTo(0, 10);
    expect(n.y).toBeCloseTo(1, 10);
  });

  it('normalize of the zero vector returns the zero vector (no NaN)', () => {
    const n = normalize(vec(0, 0));
    expect(n.x).toBe(0);
    expect(n.y).toBe(0);
  });

  it('scale multiplies magnitude by the scalar', () => {
    expect(length(scale(vec(3, 4), 2))).toBeCloseTo(10, 10);
  });

  it('add and sub compose to linearly interpolate between two points', () => {
    const a = vec(2, 2);
    const b = vec(10, 6);
    // point one quarter of the way from a to b
    const p = add(a, scale(sub(b, a), 0.25));
    expect(p.x).toBeCloseTo(4, 10);
    expect(p.y).toBeCloseTo(3, 10);
  });

  it('limit caps the magnitude of a vector but leaves shorter vectors unchanged', () => {
    const capped = limit(vec(3, 4), 2.5);
    expect(length(capped)).toBeCloseTo(2.5, 10);

    const untouched = limit(vec(3, 4), 100);
    expect(length(untouched)).toBeCloseTo(5, 10);
  });
});
