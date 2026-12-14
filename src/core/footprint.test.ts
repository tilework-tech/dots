import { describe, expect, it } from 'vitest';
import {
  circleFootprint,
  rectFootprint,
  footprintBlocksPoint,
  footprintBoundingRadius,
  footprintPushOut,
} from './footprint';
import { normalize, vec } from './vec2';

const anchor = vec(10, 10);

describe('footprintPushOut — circle', () => {
  it('pushes a penetrating point out to exactly tangent (radius clearance)', () => {
    // Circle obstacle radius 5 at (10,10); a mover of radius 1 sitting 2 units in.
    const fp = circleFootprint(5);
    const corr = footprintPushOut(fp, anchor, vec(12, 10), 1);
    const moved = vec(12 + corr.x, 10 + corr.y);
    // Rests at center-to-center distance radius(1) + circle(5) = 6.
    const d = Math.hypot(moved.x - anchor.x, moved.y - anchor.y);
    expect(d).toBeCloseTo(6, 6);
    // Correction points straight out along +x, no y component.
    expect(corr.y).toBeCloseTo(0, 6);
    expect(corr.x).toBeGreaterThan(0);
  });

  it('returns zero for a point already clear of the circle', () => {
    const fp = circleFootprint(5);
    const corr = footprintPushOut(fp, anchor, vec(30, 10), 1);
    expect(corr.x).toBe(0);
    expect(corr.y).toBe(0);
  });

  it('falls back to a fixed direction when the mover sits on the circle center', () => {
    const fp = circleFootprint(5);
    const corr = footprintPushOut(fp, anchor, vec(10, 10), 1);
    // Deterministic fixed +x push of the full (radius + circle) distance.
    expect(corr.x).toBeCloseTo(6, 6);
    expect(corr.y).toBe(0);
  });
});

describe('footprintPushOut — axis-aligned rectangle', () => {
  // A 20-wide (halfWidth 10), 4-tall (halfHeight 2) rect centered at (10,10).
  const fp = rectFootprint(10, 2);

  it('pushes a mover overlapping the top face straight out to face + radius', () => {
    // Mover radius 1 with its center on the top face (y = 12) — one radius of
    // penetration; it should be pushed straight up to face(12) + radius(1) = 13.
    const corr = footprintPushOut(fp, anchor, vec(10, 12), 1);
    const moved = vec(10 + corr.x, 12 + corr.y);
    expect(moved.x).toBeCloseTo(10, 6); // no sideways drift
    expect(moved.y).toBeCloseTo(13, 6); // face(12) + radius(1) = 13
    expect(corr.y).toBeGreaterThan(0);
  });

  it('returns zero for a mover clear of the rectangle', () => {
    const corr = footprintPushOut(fp, anchor, vec(10, 20), 1);
    expect(corr.x).toBe(0);
    expect(corr.y).toBe(0);
  });

  it('pushes a mover deep inside out through the nearest (thin) face', () => {
    // Slightly off-center toward +y; nearest face is the top (thin axis).
    const corr = footprintPushOut(fp, anchor, vec(10, 10.5), 1);
    const moved = vec(10 + corr.x, 10.5 + corr.y);
    expect(moved.y).toBeCloseTo(13, 6); // exits top face(12) + radius(1)
    expect(corr.x).toBeCloseTo(0, 6);
  });

  it('exits deterministically along the thin axis from the exact center', () => {
    const corr = footprintPushOut(fp, anchor, vec(10, 10), 1);
    // Wide-flat rect: shortest exit is along y; a fixed, non-zero correction.
    expect(corr.x).toBeCloseTo(0, 6);
    expect(Math.abs(corr.y)).toBeGreaterThan(0);
    // Lands past the top or bottom face by the mover radius.
    expect(Math.abs(corr.y)).toBeCloseTo(3, 6); // halfHeight(2) + radius(1)
  });
});

describe('footprintPushOut — oriented rectangle', () => {
  it('pushes along the rotated face normal', () => {
    // A long thin rect rotated 45°: axis along (1,1). halfWidth 10, halfHeight 1.
    const axis = normalize(vec(1, 1));
    const fp = rectFootprint(10, 1, axis);
    // The outward normal of the "long" faces is perpendicular to the axis: (-1,1)/√2.
    // Place the mover just outside that face and confirm it is pushed further along it.
    const perp = normalize(vec(-1, 1));
    const facePoint = vec(anchor.x + perp.x * 1.5, anchor.y + perp.y * 1.5); // 0.5 into the mover gap
    const corr = footprintPushOut(fp, anchor, facePoint, 1);
    // Correction is parallel to the perpendicular normal.
    const corrLen = Math.hypot(corr.x, corr.y);
    expect(corrLen).toBeGreaterThan(0);
    const dot = (corr.x / corrLen) * perp.x + (corr.y / corrLen) * perp.y;
    expect(dot).toBeCloseTo(1, 4);
  });
});

describe('footprintBlocksPoint', () => {
  it('reports a circle blocking within its radius plus clearance', () => {
    const fp = circleFootprint(5);
    expect(footprintBlocksPoint(fp, anchor, 10, 10, 1)).toBe(true); // dead center
    expect(footprintBlocksPoint(fp, anchor, 15.5, 10, 1)).toBe(true); // 5.5 out, reach 6
    expect(footprintBlocksPoint(fp, anchor, 17, 10, 1)).toBe(false); // 7 out, reach 6
  });

  it('reports an axis-aligned rectangle blocking within its extent plus clearance', () => {
    const fp = rectFootprint(10, 2); // faces at x=±10, y=±2 about (10,10)
    expect(footprintBlocksPoint(fp, anchor, 10, 10, 1)).toBe(true); // inside
    expect(footprintBlocksPoint(fp, anchor, 10, 14, 1)).toBe(false); // 2 above top face(12), reach 1
    expect(footprintBlocksPoint(fp, anchor, 10, 12.5, 1)).toBe(true); // 0.5 above face, reach 1
  });

  it('rounds rectangle corners by the clearance (Minkowski inflation)', () => {
    const fp = rectFootprint(10, 2);
    // Corner at (20,12). A point diagonally past the corner by more than the
    // clearance is free even though it is within clearance on each axis alone.
    expect(footprintBlocksPoint(fp, anchor, 20.9, 12.9, 1)).toBe(false);
    // Straight off a face by less than clearance is blocked.
    expect(footprintBlocksPoint(fp, anchor, 20.9, 10, 1)).toBe(true);
  });

  it('blocks along the true orientation of a rotated rectangle', () => {
    const axis = normalize(vec(1, 1));
    const fp = rectFootprint(10, 1, axis); // long axis along (1,1)
    // A point 6 units out along the long axis is still over the rect.
    expect(footprintBlocksPoint(fp, anchor, 10 + axis.x * 6, 10 + axis.y * 6, 0)).toBe(true);
    // The same 6 units out along the perpendicular is well clear.
    const perp = normalize(vec(-1, 1));
    expect(footprintBlocksPoint(fp, anchor, 10 + perp.x * 6, 10 + perp.y * 6, 0)).toBe(false);
  });
});

describe('footprintBoundingRadius', () => {
  it('is the circle radius', () => {
    expect(footprintBoundingRadius(circleFootprint(7))).toBeCloseTo(7, 6);
  });

  it('is the rectangle half-diagonal', () => {
    expect(footprintBoundingRadius(rectFootprint(3, 4))).toBeCloseTo(5, 6);
  });
});

describe('rectFootprint construction', () => {
  it('normalizes a non-unit axis to a unit vector', () => {
    const fp = rectFootprint(2, 1, vec(3, 0));
    expect(Math.hypot(fp.axis.x, fp.axis.y)).toBeCloseTo(1, 6);
    expect(fp.axis.x).toBeCloseTo(1, 6);
  });

  it('defaults a zero axis to the +x direction', () => {
    const fp = rectFootprint(2, 1, vec(0, 0));
    expect(fp.axis.x).toBe(1);
    expect(fp.axis.y).toBe(0);
  });
});
