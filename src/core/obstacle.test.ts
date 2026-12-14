import { describe, expect, it } from 'vitest';
import { createObstacle, DEFAULT_OBSTACLE_RADIUS } from './obstacle';
import { rectFootprint } from './footprint';
import { vec } from './vec2';

describe('createObstacle', () => {
  it('defaults to a circle footprint of DEFAULT_OBSTACLE_RADIUS and honors an explicit radius', () => {
    const dfault = createObstacle({ pos: vec(0, 0) });
    expect(dfault.footprint).toEqual({ kind: 'circle', radius: DEFAULT_OBSTACLE_RADIUS });

    const custom = createObstacle({ pos: vec(0, 0), radius: 4 });
    expect(custom.footprint).toEqual({ kind: 'circle', radius: 4 });
  });

  it('carries an explicit footprint through', () => {
    const obstacle = createObstacle({ pos: vec(0, 0), footprint: rectFootprint(6, 2) });
    expect(obstacle.footprint.kind).toBe('rect');
    if (obstacle.footprint.kind === 'rect') {
      expect(obstacle.footprint.halfWidth).toBe(6);
      expect(obstacle.footprint.halfHeight).toBe(2);
    }
  });

  it('does not alias the caller position vector into the obstacle center', () => {
    const center = vec(5, 7);
    const obstacle = createObstacle({ pos: center });

    // Corrupt the vector the caller passed in.
    center.x = 999;
    center.y = 999;

    expect(obstacle.pos.x).toBe(5);
    expect(obstacle.pos.y).toBe(7);
  });

  it('does not alias the caller footprint into the obstacle', () => {
    const footprint = rectFootprint(6, 2, vec(1, 0));
    const obstacle = createObstacle({ pos: vec(0, 0), footprint });

    // Corrupt the footprint the caller passed in after construction.
    footprint.axis.x = 999;
    footprint.axis.y = 999;

    if (obstacle.footprint.kind === 'rect') {
      expect(obstacle.footprint.axis.x).toBe(1);
      expect(obstacle.footprint.axis.y).toBe(0);
    }
  });
});
