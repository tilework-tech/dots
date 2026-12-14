import { describe, expect, it } from 'vitest';

import { capturePointObjectives, ctfObjectives, payloadObjectives } from './objective';
import type { ObjectiveBoard, ObjectiveFlag, ObjectivePoint } from './objective';
import type { SideId } from './matchdef';

/**
 * Behavior tests for the shared take/hold objective policy. Each drives the pure
 * `capturePointObjectives(side, board)` boundary with a hand-built board and asserts
 * only the observable decision — which points are offered as `take` vs `hold`, and
 * the relative urgency of a contested point. The board is plain input data; no test
 * asserts the shape of an `Objective`.
 */

function pt(id: string, owner: SideId | null, extra: Partial<ObjectivePoint> = {}): ObjectivePoint {
  return { id, owner, capturableBy: 'all', requires: {}, capturingSide: null, captureProgress: 0, ...extra };
}

function board(points: ObjectivePoint[], sides: SideId[] = ['A', 'B']): ObjectiveBoard {
  return { sides, points };
}

describe('capturePointObjectives', () => {
  it('offers a take for an eligible unowned point and a hold for an owned one', () => {
    const objs = capturePointObjectives('A', board([pt('p0', 'A'), pt('p1', null)]));
    const verbById = new Map(objs.map((o) => [o.targetId, o.verb]));

    expect(verbById.get('p0')).toBe('hold');
    expect(verbById.get('p1')).toBe('take');
  });

  it('does not offer a take for a point the side is not allowed to capture', () => {
    const objs = capturePointObjectives('A', board([pt('p0', null, { capturableBy: ['B'] })]));

    // A neither owns p0 nor may capture it, so it appears in no objective.
    expect(objs.some((o) => o.targetId === 'p0')).toBe(false);
  });

  it('gates a linear-chain take behind its unowned prerequisite', () => {
    // Empty `requires` means the linear-chain default: the first side (A, ascending) must
    // own every lower-index point to reach a target. A owns p0, so p1 is reachable; p2
    // sits behind the still-neutral p1, so A may not take it yet.
    const objs = capturePointObjectives('A', board([pt('p0', 'A'), pt('p1', null), pt('p2', null)]));
    const takes = objs.filter((o) => o.verb === 'take').map((o) => o.targetId);

    expect(takes).toContain('p1');
    expect(takes).not.toContain('p2');
  });

  it('treats a self-referencing point as independently capturable', () => {
    // The hill is capturable regardless of who owns p0 (self-reference = independent, KOTH).
    const objs = capturePointObjectives(
      'A',
      board([pt('p0', 'B'), pt('hill', null, { requires: { A: ['hill'], B: ['hill'] } })]),
    );

    expect(objs.some((o) => o.targetId === 'hill' && o.verb === 'take')).toBe(true);
  });

  it('prioritises defending an owned point an enemy is capturing over a safe one', () => {
    const safe = pt('safe', 'A');
    const contested = pt('contested', 'A', { capturingSide: 'B', captureProgress: 0.5 });
    const objs = capturePointObjectives('A', board([safe, contested]));
    const priorityById = new Map(objs.map((o) => [o.targetId, o.priority]));

    expect(priorityById.get('contested')!).toBeGreaterThan(priorityById.get('safe')!);
  });
});

/**
 * Behavior tests for the escort/deny objective policy. Each drives the pure
 * `payloadObjectives(side, board)` boundary with a hand-built board carrying a cart
 * and asserts only the observable decision — a side escorts a cart it owns and denies
 * one owned by another side. No test asserts the shape of an `Objective` or a payload.
 */
function escortBoard(cartSide: SideId, sides: SideId[] = ['A', 'B']): ObjectiveBoard {
  return { sides, points: [], payloads: [{ id: 'cart', side: cartSide }] };
}

describe('payloadObjectives', () => {
  it('offers an escort — and only an escort — for a cart the side is escorting', () => {
    const objs = payloadObjectives('A', escortBoard('A'));

    expect(objs.filter((o) => o.targetId === 'cart').map((o) => o.verb)).toEqual(['escort']);
  });

  it('offers a deny — and only a deny — for a cart escorted by another side', () => {
    const objs = payloadObjectives('B', escortBoard('A'));

    expect(objs.filter((o) => o.targetId === 'cart').map((o) => o.verb)).toEqual(['deny']);
  });
});

/**
 * Behavior tests for the capture-the-flag objective policy. Each drives the pure
 * `ctfObjectives(side, board)` boundary with a hand-built board carrying two flags and
 * asserts only the observable decision — a side always fetches the enemy flag, and once
 * its own flag leaves home it additionally, and more urgently, wants that flag recovered.
 * No test asserts the shape of an `Objective` or a flag.
 */
function ctfBoard(flags: ObjectiveFlag[], sides: SideId[] = ['A', 'B']): ObjectiveBoard {
  return { sides, points: [], flags };
}

describe('ctfObjectives', () => {
  it('offers only an offensive return on the enemy flag while its own flag rests at home', () => {
    const objs = ctfObjectives(
      'A',
      ctfBoard([
        { id: 'flag-A', side: 'A', atHome: true },
        { id: 'flag-B', side: 'B', atHome: true },
      ]),
    );

    // A fetches the enemy flag (flag-B) and, with its own flag safe, defends nothing.
    expect(objs.map((o) => o.targetId)).toEqual(['flag-B']);
    expect(objs[0]!.verb).toBe('return');
  });

  it('adds a higher-priority return on its own flag once that flag is away from home', () => {
    const objs = ctfObjectives(
      'A',
      ctfBoard([
        { id: 'flag-A', side: 'A', atHome: false },
        { id: 'flag-B', side: 'B', atHome: true },
      ]),
    );
    const priorityById = new Map(objs.map((o) => [o.targetId, o.priority]));

    // The stolen/dropped own flag becomes a target the side wants recovered...
    expect(objs.some((o) => o.targetId === 'flag-A' && o.verb === 'return')).toBe(true);
    // ...and recovering it outranks fetching the enemy flag.
    expect(priorityById.get('flag-A')!).toBeGreaterThan(priorityById.get('flag-B')!);
  });
});
