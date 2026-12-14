import { describe, expect, it } from 'vitest';
import { activePoint, loupePlacement, thumbSide } from './thumb';

const PHONE = { width: 844, height: 390 };
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('activePoint (where a finger drawing a route really points)', () => {
  it('leaves mouse and pen input exactly where the pointer is', () => {
    expect(activePoint({ x: 400, y: 200 }, PHONE, 'mouse')).toEqual({ x: 400, y: 200 });
    expect(activePoint({ x: 400, y: 200 }, PHONE, 'pen')).toEqual({ x: 400, y: 200 });
  });

  it('aims a touch 40 px above the finger', () => {
    expect(activePoint({ x: 400, y: 200 }, PHONE, 'touch')).toEqual({ x: 400, y: 160 });
  });

  it('turns sideways (to the left) near the top edge, where there is no room above', () => {
    const p = activePoint({ x: 400, y: 20 }, PHONE, 'touch');
    expect(p.y).toBeCloseTo(20, 5);
    expect(p.x).toBeCloseTo(360, 5);
  });

  it('turns to the right instead in the top-left corner', () => {
    const p = activePoint({ x: 30, y: 20 }, PHONE, 'touch');
    expect(p.x).toBeCloseTo(70, 5);
    expect(p.y).toBeCloseTo(20, 5);
  });

  it('never jumps as the finger slides toward the top edge', () => {
    let last = activePoint({ x: 400, y: 160 }, PHONE, 'touch');
    for (let y = 159; y >= 0; y--) {
      const p = activePoint({ x: 400, y }, PHONE, 'touch');
      expect(dist(p, last)).toBeLessThan(4);
      last = p;
    }
  });

  it('stays 40 px from the finger wherever the finger is', () => {
    for (const finger of [{ x: 400, y: 300 }, { x: 400, y: 30 }, { x: 10, y: 10 }, { x: 830, y: 380 }]) {
      expect(dist(activePoint(finger, PHONE, 'touch'), finger)).toBeCloseTo(40, 5);
    }
  });
});

describe('a drag that crosses the top-left corner', () => {
  it('keeps turning the same way it started, so the point never jumps across the finger', () => {
    const side = thumbSide({ x: 120, y: 30 }, PHONE);
    let last = activePoint({ x: 120, y: 30 }, PHONE, 'touch', side);
    for (let x = 119; x >= 10; x--) {
      const p = activePoint({ x, y: 30 }, PHONE, 'touch', side);
      expect(dist(p, last)).toBeLessThan(4);
      last = p;
    }
  });
});

describe('loupePlacement', () => {
  const RADIUS = 48;
  const FINGER = 22;

  it('keeps the loupe on screen and off both the finger and the point it magnifies, anywhere on a phone', () => {
    for (let x = 0; x <= PHONE.width; x += 40) {
      for (let y = 0; y <= PHONE.height; y += 30) {
        const finger = { x, y };
        const active = activePoint(finger, PHONE, 'touch');
        const loupe = loupePlacement(active, finger, PHONE, RADIUS);
        expect(loupe.x - RADIUS).toBeGreaterThanOrEqual(0);
        expect(loupe.x + RADIUS).toBeLessThanOrEqual(PHONE.width);
        expect(loupe.y - RADIUS).toBeGreaterThanOrEqual(0);
        expect(loupe.y + RADIUS).toBeLessThanOrEqual(PHONE.height);
        expect(dist(loupe, finger)).toBeGreaterThanOrEqual(RADIUS + FINGER);
        expect(dist(loupe, active)).toBeGreaterThan(RADIUS);
      }
    }
  });
});
