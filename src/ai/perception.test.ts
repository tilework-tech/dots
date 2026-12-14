import { describe, expect, it } from 'vitest';
import type { SideId } from '../core/matchdef';
import { distance } from '../core/vec2';
import {
  anchorFor,
  buzzerMetric,
  campaignRatio,
  closestFoe,
  oppositionFor,
  recoverPoint,
  retreatDir,
  threatBeside,
  threatNear,
} from './perception';
import type { BoardView, DotView, PointView } from './view';

function dot(id: number, team: SideId, x: number, y: number, hp = 7): DotView {
  return { id, team, pos: { x, y }, hp, vel: { x: 0, y: 0 }, target: null, waypoints: [], arrived: false };
}

function point(x: number, owner: SideId | null, progress: { team: SideId; value: number } | null = null): PointView {
  return {
    pos: { x, y: 0 },
    radius: 8,
    owner,
    capturingSide: progress?.team ?? null,
    captureProgress: progress?.value ?? 0,
  };
}

describe('anchorFor', () => {
  it('is the owned point adjacent to the front, on the team side of it', () => {
    const points = [point(0, 'A'), point(40, 'A'), point(80, null), point(120, 'B'), point(160, 'B')];
    expect(anchorFor(points, 'B', 2)).toBe(3);
    expect(anchorFor(points, 'A', 2)).toBe(1);
  });

  it('is -1 when there is no front', () => {
    const points = [point(0, 'B'), point(40, 'B')];
    expect(anchorFor(points, 'B', -1)).toBe(-1);
  });
});

describe('oppositionFor', () => {
  const objective = point(40, 'A');
  const from = { x: 80, y: 0 }; // the anchor centre, 40 away
  const skip = 8; // the anchor's own arena is not "in the way"

  it('counts a foe standing on the objective in full', () => {
    expect(oppositionFor([dot(1, 'A', 42, 3)], 'A', from, skip, objective, 0)).toBe(7);
  });

  it('counts a foe anywhere in the band between the arenas in full, however far off the lane', () => {
    const onLane = oppositionFor([dot(1, 'A', 60, 0)], 'A', from, skip, objective, 0);
    const offLane = oppositionFor([dot(1, 'A', 60, 19)], 'A', from, skip, objective, 0);
    expect(onLane).toBe(7);
    expect(offLane).toBe(7);
  });

  it('ignores a foe behind the anchor or inside its arena', () => {
    expect(oppositionFor([dot(1, 'A', 95, 0)], 'A', from, skip, objective, 0)).toBe(0);
    expect(oppositionFor([dot(1, 'A', 76, 0)], 'A', from, skip, objective, 0)).toBe(0);
  });

  it('fades a foe past the objective linearly from its rim to zero at three radii from the centre', () => {
    const near = { x: 60, y: 0 }; // a wave already closer than three radii
    const atTwoRadii = oppositionFor([dot(1, 'A', 24, 0)], 'A', near, skip, objective, 0);
    const beyondThree = oppositionFor([dot(1, 'A', 10, 0)], 'A', near, skip, objective, 0);
    expect(atTwoRadii).toBeCloseTo(3.5, 5);
    expect(beyondThree).toBe(0);
  });

  it('still sees a foe beyond three radii when the wave itself is farther out than that', () => {
    // From 40 away, a foe 30 past the objective reaches it before the wave does: it counts.
    const farSide = oppositionFor([dot(1, 'A', 10, 0)], 'A', from, skip, objective, 0);
    expect(farSide).toBeCloseTo(7 * (40 - 30) / (40 - 8), 5);
    expect(oppositionFor([dot(1, 'A', -2, 0)], 'A', from, skip, objective, 0)).toBe(0);
  });

  it('counts a foe within the engage radius of the origin in full', () => {
    const group = { x: 60, y: 0 };
    expect(oppositionFor([dot(1, 'A', 66, 8)], 'A', group, 0, objective, 12)).toBe(7);
  });

  it('ignores own-team dots', () => {
    expect(oppositionFor([dot(2, 'B', 40, 0)], 'A', from, skip, objective, 0)).toBe(0);
  });

  it('ignores dead foes', () => {
    expect(oppositionFor([dot(1, 'A', 40, 0, 0)], 'A', from, skip, objective, 0)).toBe(0);
  });
});

describe('closestFoe', () => {
  const arena = point(40, 'A');

  it('picks the foe inside the arena closest to the origin, ignoring foes outside it', () => {
    const dots = [dot(1, 'A', 46, 4), dot(2, 'A', 34, -5), dot(3, 'A', 52, 0), dot(4, 'B', 41, 0)];
    expect(closestFoe(dots, 'A', { x: 40, y: 0 }, arena, 0)).toEqual({ x: 46, y: 4 });
  });

  it('also sees a foe within the engage radius of the origin though it stands outside the arena', () => {
    const dots = [dot(1, 'A', 46, 4), dot(2, 'A', 62, 0)];
    expect(closestFoe(dots, 'A', { x: 60, y: 0 }, arena, 12)).toEqual({ x: 62, y: 0 });
    expect(closestFoe(dots, 'A', { x: 60, y: 0 }, arena, 0)).toEqual({ x: 46, y: 4 });
  });

  it('is null when no living foe stands inside the arena or within reach', () => {
    const dots = [dot(1, 'A', 52, 0), dot(2, 'A', 40, 0, 0)];
    expect(closestFoe(dots, 'A', { x: 40, y: 0 }, arena, 0)).toBeNull();
  });
});

describe('threatNear', () => {
  const centre = { x: 80, y: 0 };

  it('weighs a foe by a linear falloff over the reach', () => {
    expect(threatNear([dot(1, 'A', 80, 0)], 'A', centre, 40)).toBe(7);
    expect(threatNear([dot(1, 'A', 60, 0)], 'A', centre, 40)).toBeCloseTo(3.5, 5);
    expect(threatNear([dot(1, 'A', 40, 0)], 'A', centre, 40)).toBe(0);
  });
});

describe('retreatDir', () => {
  const points = [point(0, 'A'), point(40, 'A'), point(80, null), point(120, 'B'), point(160, 'B')];

  it("points along the lane toward the team's own base", () => {
    const b = retreatDir(points, 'B');
    expect(b.x).toBeCloseTo(1, 9);
    expect(b.y).toBeCloseTo(0, 9);
    const a = retreatDir(points, 'A');
    expect(a.x).toBeCloseTo(-1, 9);
    expect(a.y).toBeCloseTo(0, 9);
  });

  it('follows the lane however it is laid out', () => {
    const mirrored = [point(160, 'A'), point(120, 'A'), point(80, null), point(40, 'B'), point(0, 'B')];
    const b = retreatDir(mirrored, 'B');
    expect(b.x).toBeCloseTo(-1, 9);
    expect(b.y).toBeCloseTo(0, 9);
  });
});

describe('recoverPoint', () => {
  const dir = { x: 1, y: 0 };
  const line = { x: 40, y: 0 };

  it('sits a healing distance behind the line along the retreat direction when nothing threatens it', () => {
    const p = recoverPoint([], 'A', line, dir);
    expect(p.y).toBeCloseTo(0, 9);
    expect(p.x).toBeGreaterThanOrEqual(52); // clear of a foe on the line: past regen block and lunge reach
    expect(p.x).toBeLessThanOrEqual(64); // but not a march home
  });

  it('steps further back until every foe is out of reach of it', () => {
    const foes = [dot(1, 'A', 56, 0), dot(2, 'A', 60, 2)];
    const p = recoverPoint(foes, 'A', line, dir);
    for (const f of foes) expect(distance(f.pos, p)).toBeGreaterThanOrEqual(8);
    expect(p.x).toBeGreaterThan(60);
  });

  it('ignores own dots and dead foes', () => {
    const clear = recoverPoint([], 'A', line, dir);
    const crowded = recoverPoint([dot(1, 'B', clear.x, clear.y), dot(2, 'A', clear.x, clear.y, 0)], 'A', line, dir);
    expect(crowded).toEqual(clear);
  });
});

describe('threatBeside', () => {
  const anchor = point(80, 'B');
  const objective = { x: 40, y: 0 };
  const reach = 32; // anchor-to-objective distance less the objective's radius, as the brain passes it

  it('ignores a foe ahead of the anchor toward the objective — that is the wave’s business', () => {
    expect(threatBeside([dot(1, 'A', 66, 0)], 'A', anchor, objective, reach)).toBe(0);
    // Ahead means past the arena's forward rim, however far off the lane — even one well inside the reach.
    expect(threatBeside([dot(2, 'A', 70, 20)], 'A', anchor, objective, reach)).toBe(0);
  });

  it('weighs a foe inside, beside, or behind the anchor from full at the centre to nothing at the reach', () => {
    expect(threatBeside([dot(0, 'A', 80, 0)], 'A', anchor, objective, reach)).toBe(7); // on the centre
    expect(threatBeside([dot(1, 'A', 76, 0)], 'A', anchor, objective, reach)).toBeCloseTo(7 * (1 - 4 / 32), 9); // inside, on the objective side
    expect(threatBeside([dot(2, 'A', 80, 10)], 'A', anchor, objective, reach)).toBeCloseTo(7 * (1 - 10 / 32), 9); // beside
    expect(threatBeside([dot(3, 'A', 94, 0)], 'A', anchor, objective, reach)).toBeCloseTo(7 * (1 - 14 / 32), 9); // behind
    // Outside the arena but short of its forward rim still counts: this is where a flanking blob stands.
    expect(threatBeside([dot(4, 'A', 76, 10)], 'A', anchor, objective, reach)).toBeCloseTo(7 * (1 - Math.sqrt(116) / 32), 9);
    expect(threatBeside([dot(5, 'A', 112, 0)], 'A', anchor, objective, reach)).toBe(0); // behind, at the reach
  });
});

describe('campaignRatio', () => {
  function board(dots: DotView[], pool: { A: number; B: number }, pending: { A: number; B: number }): BoardView {
    return {
      dots,
      capturePoints: [],
      pool,
      spawn: { A: { x: 0, y: 0 }, B: { x: 160, y: 0 } },
      pendingRespawns: pending,
      elapsed: 0,
      timeLimit: Infinity,
      bounds: null,
      obstacles: [],
      navGrid: null,
    };
  }

  it('is the foe’s living strength plus reserves over mine, reserves counted at full health', () => {
    const dots = [
      ...Array.from({ length: 12 }, (_, i) => dot(i + 1, 'B', 80, i)),
      ...Array.from({ length: 6 }, (_, i) => dot(101 + i, 'A', 40, i)),
    ];
    // Me: 84 living + 11 reserves × 7 = 161. Foe: 42 living + 2 reserves × 7 = 56.
    expect(campaignRatio(board(dots, { A: 0, B: 10 }, { A: 2, B: 1 }), 'B')).toBeCloseTo(56 / 161, 9);
  });

  it('is infinite when I have nothing left and the foe does, and one when neither side has anything', () => {
    expect(campaignRatio(board([dot(1, 'A', 40, 0)], { A: 0, B: 0 }, { A: 0, B: 0 }), 'B')).toBe(Infinity);
    expect(campaignRatio(board([], { A: 0, B: 0 }, { A: 0, B: 0 }), 'B')).toBe(1);
  });
});

describe('buzzerMetric', () => {
  it('scores one per owned point for me, minus one per foe point, plus capture progress toward the capturer', () => {
    const points = [point(0, 'A'), point(40, 'A'), point(80, null, { team: 'B', value: 0.5 }), point(120, 'B'), point(160, 'B')];
    expect(buzzerMetric(points, 'B')).toBeCloseTo(0.5, 5);
    expect(buzzerMetric(points, 'A')).toBeCloseTo(-0.5, 5);
  });
});
