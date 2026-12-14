import { describe, expect, it } from 'vitest';
import { labelPlacement, selectionLabel } from './selection-label';

describe('the selection label', () => {
  it('shows the count taken out of the group, and asks the player to keep holding for the rest', () => {
    expect(selectionLabel({ grabbed: 4, company: 24, dragging: false, locked: false })).toEqual({ count: '4 of 24', hint: 'Keep holding to select all.' });
  });

  it('tells the player a longer hold takes the whole group when a drag takes only part of it', () => {
    expect(selectionLabel({ grabbed: 4, company: 24, dragging: true, locked: false })).toEqual({ count: '4 of 24', hint: 'Hold longer to select all.' });
  });

  it('counts a whole group, or a grab with no group to compare, as selected', () => {
    expect(selectionLabel({ grabbed: 24, company: 24, dragging: false, locked: false })).toEqual({ count: '24 selected', hint: null });
    expect(selectionLabel({ grabbed: 5, company: null, dragging: true, locked: false })).toEqual({ count: '5 selected', hint: null });
  });

  it('says when nothing is grabbed, and when what is under the press takes no orders', () => {
    expect(selectionLabel({ grabbed: 0, company: null, dragging: true, locked: false }).count).toBe('No troops selected');
    expect(selectionLabel({ grabbed: 0, company: null, dragging: false, locked: false }).count).toBe('0 selected');
    expect(selectionLabel({ grabbed: 0, company: null, dragging: false, locked: true }).count).toBe('You can’t move this unit.');
    expect(selectionLabel({ grabbed: 0, company: null, dragging: true, locked: true }).count).toBe('You can’t move this unit.');
  });

  it('counts what a grab took even when a unit under the press takes no orders', () => {
    expect(selectionLabel({ grabbed: 3, company: 3, dragging: true, locked: true }).count).toBe('3 selected');
  });
});

describe('where the selection label stands', () => {
  const phone = { width: 844, height: 390 };
  const size = { width: 150, height: 52 };
  /** Whether a label centred at `at` overlaps a fingertip disc of radius `r` at `finger`. */
  const covers = (at: { x: number; y: number }, finger: { x: number; y: number }, r: number) => {
    const nx = Math.max(at.x - size.width / 2, Math.min(finger.x, at.x + size.width / 2));
    const ny = Math.max(at.y - size.height / 2, Math.min(finger.y, at.y + size.height / 2));
    return Math.hypot(nx - finger.x, ny - finger.y) < r;
  };
  const onScreen = (at: { x: number; y: number }, view: { width: number; height: number }) =>
    at.x - size.width / 2 >= 0 && at.x + size.width / 2 <= view.width && at.y - size.height / 2 >= 0 && at.y + size.height / 2 <= view.height;

  it('stands above the pointer, clear of a fingertip, wherever the finger is on a phone', () => {
    for (const finger of [{ x: 420, y: 300 }, { x: 420, y: 120 }, { x: 30, y: 380 }, { x: 830, y: 60 }, { x: 420, y: 10 }]) {
      const at = labelPlacement(finger, finger, size, phone);
      expect(onScreen(at, phone)).toBe(true);
      expect(covers(at, finger, 44)).toBe(false);
    }
  });

  it('stands right above the pointer when there is room', () => {
    const at = labelPlacement({ x: 420, y: 300 }, { x: 420, y: 300 }, size, phone);
    expect(at.x).toBe(420);
    expect(at.y).toBeLessThan(300);
  });

  it('keeps clear of both the finger and the point it aims at on a touch drag', () => {
    const finger = { x: 420, y: 300 };
    const aim = { x: 420, y: 260 };
    const at = labelPlacement(aim, finger, size, phone);
    expect(covers(at, finger, 44)).toBe(false);
    expect(covers(at, aim, 14)).toBe(false);
    expect(onScreen(at, phone)).toBe(true);
  });

  it('keeps clear of the loupe that magnifies the aim point beside it', () => {
    const finger = { x: 420, y: 300 };
    const aim = { x: 420, y: 260 };
    const loupe = { x: 348, y: 260, r: 48 };
    const at = labelPlacement(aim, finger, size, phone, [loupe]);
    expect(covers(at, loupe, loupe.r)).toBe(false);
    expect(covers(at, finger, 44)).toBe(false);
    expect(onScreen(at, phone)).toBe(true);
  });

  it('keeps clear of the mouse pointer on a desktop', () => {
    const desk = { width: 1280, height: 800 };
    const pointer = { x: 640, y: 400 };
    const at = labelPlacement(pointer, null, size, desk);
    expect(covers(at, pointer, 20)).toBe(false);
    expect(onScreen(at, desk)).toBe(true);
  });
});
