/**
 * The AI on a hidden map: it plans only from what its own side has scouted, and scouts to
 * find what it has not. {@link knownView} cuts a board down to what the side knows (sites
 * on scouted ground, enemies its units can see now); {@link exploreTarget} picks the next
 * piece of unscouted ground to look at. Pure and deterministic (cell-index tie-breaks).
 */

import { SCOUT_RADIUS } from '../core/knowledge';
import type { SideId } from '../core/matchdef';
import type { Vec2 } from '../core/vec2';
import type { BoardView, DotView } from './view';

/** The scouted-ground reads the AI needs (a `SideKnowledge`). */
export interface KnownGround {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly scouted: Uint8Array;
  knows(p: Vec2): boolean;
}

/** The board as side `me` knows it: sites on ground it has scouted (and villages that have changed hands), and only the enemies its units see now. */
export function knownView(view: BoardView, me: SideId, ground: KnownGround): BoardView {
  const eyes = view.dots.filter((d) => d.team === me && d.hp > 0);
  const sight = SCOUT_RADIUS * SCOUT_RADIUS;
  const seen = (d: DotView): boolean => eyes.some((e) => {
    const dx = e.pos.x - d.pos.x;
    const dy = e.pos.y - d.pos.y;
    return dx * dx + dy * dy <= sight;
  });
  return {
    ...view,
    dots: view.dots.filter((d) => d.team === me || seen(d)),
    capturePoints: view.capturePoints.filter((p) => (view.courseAttacker === undefined && p.owner === me) || ground.knows(p.pos)),
    villages: (view.villages ?? []).filter((v) => v.owner === me || v.revealed || ground.knows(v.pos)),
    flags: (view.flags ?? []).filter((f) => f.side === me || ground.knows(f.pos)),
    payloads: (view.payloads ?? []).filter((p) => p.side === me || ground.knows(p.pos)),
    obstacles: view.obstacles.filter((o) => ground.knows(o.pos)),
  };
}

/** How many sites (points, villages, flags, carts) of the full board side `me` has not yet found. */
export function unfoundSites(full: BoardView, known: BoardView): number {
  return full.capturePoints.length - known.capturePoints.length
    + (full.villages?.length ?? 0) - (known.villages?.length ?? 0)
    + (full.flags?.length ?? 0) - (known.flags?.length ?? 0)
    + (full.payloads?.length ?? 0) - (known.payloads?.length ?? 0);
}

/** Candidate ground is sampled every this many knowledge cells. */
const LATTICE = 6;

/**
 * The unscouted ground a party at `from` should look at next: the sampled unscouted cell
 * that is nearest, weighted toward the middle of the map by `pull` (where the ground
 * between the two sides lies), keeping `spread` world units off ground another party is
 * already bound for. `null` once nothing is left unscouted.
 */
export function exploreTarget(
  ground: KnownGround,
  from: Vec2,
  bounds: { width: number; height: number },
  pull: number,
  claimed: readonly Vec2[] = [],
  spread = 60,
  lattice = LATTICE,
): Vec2 | null {
  const centre = { x: bounds.width / 2, y: bounds.height / 2 };
  let best: Vec2 | null = null;
  let bestScore = Infinity;
  const half = Math.floor(lattice / 2);
  for (let row = half; row < ground.rows; row += lattice) {
    for (let col = half; col < ground.cols; col += lattice) {
      if (ground.scouted[row * ground.cols + col] === 1) continue;
      const c = { x: (col + 0.5) * ground.cellSize, y: (row + 0.5) * ground.cellSize };
      let score = Math.hypot(c.x - from.x, c.y - from.y) + pull * Math.hypot(c.x - centre.x, c.y - centre.y);
      for (const other of claimed) if (Math.hypot(c.x - other.x, c.y - other.y) < spread) score += spread * 4;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
  }
  // Unscouted ground can remain between the samples once every sample is scouted.
  if (best === null && lattice > 1) return exploreTarget(ground, from, bounds, pull, claimed, spread, 1);
  return best;
}
