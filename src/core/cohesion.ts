import type { Dot } from './dot';
import { cellKey } from './cell-key';
import { SpatialGrid } from './spatial-grid';

/** Prototype dials, in world units and seconds. */
export const COHESION = {
  linkGap: 1.5,
  /** The tighter link classic combat (see `Simulation` `classicCombat`) groups formations by. */
  classicLinkGap: 0.8,
  formationRadius: 24,
  minFormationSize: 6,
  maxDamagePenalty: 0.4,
  /** Extra damage a fully disrupted formation takes, as a fraction of each blow. */
  maxVulnerability: 1,
  buildSeconds: 2,
  recoverSeconds: 3,
} as const;

/**
 * Facing and flank dials. A formation faces the way it marches (turning quickly
 * while it moves free of contact) or the way it is first struck from, and turns only
 * slowly toward fresh pressure once engaged — so a force pinned from one side cannot
 * also face a second force arriving on its flank or rear. A blow from more than
 * `flankFromCos` off the front starts to land harder, up to `bonus` extra damage
 * from `rearFromCos` round to straight behind.
 */
export const FLANK = {
  /** Extra damage (a fraction of a normal blow) a blow from straight behind deals. */
  bonus: 2,
  /** Cosine off the front where a blow starts to count as a flank blow (about 90°). */
  flankFromCos: 0,
  /** Cosine off the front where a blow counts fully as a rear blow (about 135°). */
  rearFromCos: -0.7,
  /** How fast an engaged formation turns toward the pressure on it, per second. */
  engagedTurn: 0.3,
  /** How fast a formation free of contact turns to face its march, per second. */
  marchTurn: 4,
  /** Mean speed above which a formation free of contact counts as marching. */
  marchSpeed: 3,
  /** Distance between formation centres at which a blow's direction counts in full. */
  depth: 6,
  /** Seconds `flanked` takes to rise from 0 to 1 (and twice that to fall back). */
  displaySeconds: 0.4,
} as const;

/** Scratch vector the front update turns into. */
const turned = { x: 0, y: 0 };

/**
 * Turn the unit front `(fx, fy)` toward the unit direction `(tx, ty)` by `amount`
 * (normalized lerp) into `turned`. Facing straight away, it swings through the
 * left-hand side so it still turns. A turn that cancels out leaves the front as it was.
 */
function turnToward(fx: number, fy: number, tx: number, ty: number, amount: number): void {
  if (fx * tx + fy * ty < -0.99) {
    tx = -fy;
    ty = fx;
  }
  const x = fx + tx * amount;
  const y = fy + ty * amount;
  const length = Math.sqrt(x * x + y * y);
  if (length === 0) {
    turned.x = fx;
    turned.y = fy;
  } else {
    turned.x = x / length;
    turned.y = y / length;
  }
}

/**
 * Working storage for {@link updateCohesion}, reused across calls so a step's
 * cohesion pass allocates nothing once it has grown to the largest army seen.
 * Formations are stored flat: formation `g` is `members[groupStart[g]]` up to
 * `members[groupStart[g + 1]]`, in the order they were reached.
 */
export class CohesionScratch {
  private capacity = 0;
  readonly grid = new SpatialGrid();
  ordered = new Int32Array(0);
  membership = new Int32Array(0);
  members = new Int32Array(0);
  groupStart = new Int32Array(1);
  centreX = new Float64Array(0);
  centreY = new Float64Array(0);
  pressureX = new Float64Array(0);
  pressureY = new Float64Array(0);
  pressureCount = new Float64Array(0);
  blowFrom = new Float64Array(0);
  blowWeight = new Float64Array(0);
  flank = new Float64Array(0);
  worst = new Float64Array(0);

  ensure(n: number): void {
    if (n <= this.capacity) return;
    const cap = this.capacity === 0 ? n : Math.max(n, this.capacity * 2);
    this.capacity = cap;
    this.ordered = new Int32Array(cap);
    this.membership = new Int32Array(cap);
    this.members = new Int32Array(cap);
    this.groupStart = new Int32Array(cap + 1);
    this.centreX = new Float64Array(cap);
    this.centreY = new Float64Array(cap);
    this.pressureX = new Float64Array(cap);
    this.pressureY = new Float64Array(cap);
    this.pressureCount = new Float64Array(cap);
    this.blowFrom = new Float64Array(cap * 2);
    this.blowWeight = new Float64Array(cap);
    this.flank = new Float64Array(cap);
    this.worst = new Float64Array(cap);
  }
}

/** Set a dot's front, reusing its own front record when it has one. */
function setFront(dot: Dot, x: number, y: number): void {
  const front = dot.front;
  if (front === undefined) {
    dot.front = { x, y };
  } else {
    front.x = x;
    front.y = y;
  }
}

/**
 * Update each formation's shared front from where it is struck and where it marches.
 * The front lives on the dots (averaged over the group), like cohesion memory, so
 * merging or splitting groups cannot instantly reset it.
 */
function updateFronts(dots: readonly Dot[], s: CohesionScratch, groups: number, dt: number): void {
  const members = s.members;
  for (let g = 0; g < groups; g++) {
    const start = s.groupStart[g]!;
    const end = s.groupStart[g + 1]!;
    const size = end - start;
    const count = s.pressureCount[g]!;
    let fx = 0;
    let fy = 0;
    let vx = 0;
    let vy = 0;
    for (let k = start; k < end; k++) {
      const dot = dots[members[k]!]!;
      if (dot.front !== undefined) {
        fx += dot.front.x;
        fy += dot.front.y;
      }
      vx += dot.vel.x;
      vy += dot.vel.y;
    }
    let hasFront = false;
    let frontX = 0;
    let frontY = 0;
    const frontLength = Math.sqrt(fx * fx + fy * fy);
    if (frontLength !== 0) {
      hasFront = true;
      frontX = fx / frontLength;
      frontY = fy / frontLength;
    } else {
      // Fronts of a merged group cancelled out: keep its seed dot's.
      const seed = dots[members[start]!]!.front;
      if (seed !== undefined) {
        hasFront = true;
        frontX = seed.x;
        frontY = seed.y;
      }
    }
    const px = s.pressureX[g]!;
    const py = s.pressureY[g]!;
    const struckLength = count > 0 ? Math.sqrt(px * px + py * py) : 0;
    const marchLength = count === 0 ? Math.sqrt(vx * vx + vy * vy) : 0;
    const speedSq = (vx * vx + vy * vy) / (size * size);
    if (struckLength !== 0) {
      const sx = px / struckLength;
      const sy = py / struckLength;
      if (!hasFront) {
        frontX = sx;
        frontY = sy;
      } else {
        turnToward(frontX, frontY, sx, sy, FLANK.engagedTurn * dt);
        frontX = turned.x;
        frontY = turned.y;
      }
      hasFront = true;
    } else if (marchLength !== 0 && speedSq > FLANK.marchSpeed * FLANK.marchSpeed) {
      const mx = vx / marchLength;
      const my = vy / marchLength;
      if (!hasFront) {
        frontX = mx;
        frontY = my;
      } else {
        turnToward(frontX, frontY, mx, my, Math.min(1, FLANK.marchTurn * dt));
        frontX = turned.x;
        frontY = turned.y;
      }
      hasFront = true;
    }
    if (!hasFront) continue;
    for (let k = start; k < end; k++) setFront(dots[members[k]!]!, frontX, frontY);
  }
}

/**
 * Ease each dot's read-only `flanked` display value toward the worst blow it took
 * this step (`worst`, aligned with `dots`).
 */
function updateFlanked(dots: readonly Dot[], worst: Float64Array, dt: number): void {
  const rise = dt / FLANK.displaySeconds;
  for (let i = 0; i < dots.length; i++) {
    const dot = dots[i]!;
    const previous = dot.flanked ?? 0;
    const goal = worst[i]!;
    const next = goal > previous ? Math.min(goal, previous + rise) : Math.max(goal, previous - rise / 2);
    if (next > 0 || dot.flanked !== undefined) dot.flanked = next;
  }
}

/**
 * Turn each formation's front and score every blow's flank factor into `s.flank`
 * (aligned with `dots` by attacker): how squarely it lands from off the defender's
 * front, weighted by how clearly it comes from another formation. Also eases each
 * dot's read-only `flanked` display value.
 */
function updateFlanks(dots: readonly Dot[], s: CohesionScratch, groups: number, targets: Int32Array, dt: number): void {
  updateFronts(dots, s, groups, dt);
  const n = dots.length;
  const worst = s.worst;
  worst.fill(0, 0, n);
  const { ordered, blowFrom, blowWeight, flank } = s;
  for (let o = 0; o < n; o++) {
    const i = ordered[o]!;
    const target = targets[i]!;
    if (target < 0 || blowWeight[i] === 0) continue;
    const front = dots[target]!.front;
    if (front === undefined) continue;
    const cos = blowFrom[i * 2]! * front.x + blowFrom[i * 2 + 1]! * front.y;
    const t = (FLANK.flankFromCos - cos) / (FLANK.flankFromCos - FLANK.rearFromCos);
    flank[i] = (t <= 0 ? 0 : t >= 1 ? 1 : t) * blowWeight[i]!;
    if (flank[i]! > worst[target]!) worst[target] = flank[i]!;
  }
  updateFlanked(dots, worst, dt);
}

/**
 * Share pressure across connected allies, bounded around a stable seed so a
 * thin chain cannot carry it across the map. Only incoming contact attacks count.
 * Directional dispersion measures multiple fronts; one isolated rear attacker
 * contributes at most one effective opposing attacker and cannot cause a penalty.
 * Memory stays on dots so merging/splitting groups cannot instantly reset it.
 *
 * Returns each attacker's flank factor (aligned with `dots`; entries past
 * `dots.length` are meaningless). It lives in `scratch`, so it is valid only until
 * the next call that is given the same scratch.
 */
export function updateCohesion(
  dots: readonly Dot[],
  targets: Int32Array,
  dt: number,
  classic = false,
  scratch: CohesionScratch = new CohesionScratch(),
): Float64Array {
  const s = scratch;
  const n = dots.length;
  s.ensure(n);
  const linkGap = classic ? COHESION.classicLinkGap : COHESION.linkGap;
  // Dots by id (a stable insertion sort: dots are nearly always in id order already).
  const ordered = s.ordered;
  for (let i = 0; i < n; i++) {
    const id = dots[i]!.id;
    let k = i;
    while (k > 0 && dots[ordered[k - 1]!]!.id > id) {
      ordered[k] = ordered[k - 1]!;
      k--;
    }
    ordered[k] = i;
  }
  let maxDiameter = 2;
  for (const dot of dots) maxDiameter = Math.max(maxDiameter, dot.radius * 2);
  const cellSize = maxDiameter + linkGap;
  const grid = s.grid;
  grid.reset();
  for (let o = 0; o < n; o++) {
    const i = ordered[o]!;
    const p = dots[i]!.pos;
    grid.add(cellKey(Math.floor(p.x / cellSize), Math.floor(p.y / cellSize)), i);
  }
  grid.finish();
  const items = grid.items;
  const membership = s.membership;
  membership.fill(-1, 0, n);
  const members = s.members;
  const groupStart = s.groupStart;
  let groups = 0;
  let reached = 0;
  for (let o = 0; o < n; o++) {
    const seed = ordered[o]!;
    if (membership[seed] !== -1) continue;
    groupStart[groups] = reached;
    members[reached++] = seed;
    membership[seed] = groups;
    const origin = dots[seed]!;
    for (let cursor = groupStart[groups]!; cursor < reached; cursor++) {
      const a = dots[members[cursor]!]!;
      const cx = Math.floor(a.pos.x / cellSize), cy = Math.floor(a.pos.y / cellSize);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const slot = grid.find(cellKey(cx + dx, cy + dy));
        if (slot < 0) continue;
        for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
          const j = items[k]!;
          const b = dots[j]!;
          if (membership[j] !== -1 || a.side !== b.side) continue;
          if (Math.hypot(b.pos.x - origin.pos.x, b.pos.y - origin.pos.y) > COHESION.formationRadius) continue;
          if (Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y) > a.radius + b.radius + linkGap) continue;
          membership[j] = groups;
          members[reached++] = j;
        }
      }
    }
    groups++;
  }
  groupStart[groups] = reached;
  // Pressure runs between formation centres, not between the two dots in contact: a
  // knot of attackers that has pushed into the enemy's middle stands on the enemy
  // formation's own centre, so the blows on it come from no direction and it is not
  // enveloped, while a force caught between two attacking formations is.
  const { centreX, centreY, pressureX, pressureY, pressureCount, blowFrom, blowWeight, flank } = s;
  for (let g = 0; g < groups; g++) {
    const start = groupStart[g]!, end = groupStart[g + 1]!;
    let x = 0, y = 0;
    for (let k = start; k < end; k++) { x += dots[members[k]!]!.pos.x; y += dots[members[k]!]!.pos.y; }
    centreX[g] = x / (end - start);
    centreY[g] = y / (end - start);
  }
  pressureX.fill(0, 0, groups);
  pressureY.fill(0, 0, groups);
  pressureCount.fill(0, 0, groups);
  blowFrom.fill(0, 0, n * 2);
  blowWeight.fill(0, 0, n);
  for (let o = 0; o < n; o++) {
    const i = ordered[o]!;
    const target = targets[i]!;
    if (target < 0) continue;
    // Classic combat measures each blow dot to dot.
    const fromX = classic ? dots[i]!.pos.x : centreX[membership[i]!]!;
    const fromY = classic ? dots[i]!.pos.y : centreY[membership[i]!]!;
    const atX = classic ? dots[target]!.pos.x : centreX[membership[target]!]!;
    const atY = classic ? dots[target]!.pos.y : centreY[membership[target]!]!;
    const x = fromX - atX, y = fromY - atY;
    const length = classic ? Math.hypot(x, y) : Math.sqrt(x * x + y * y);
    if (length === 0) continue;
    const weight = classic ? 1 : Math.min(1, length / FLANK.depth);
    blowFrom[i * 2] = x / length;
    blowFrom[i * 2 + 1] = y / length;
    blowWeight[i] = weight;
    const g = membership[target]!;
    pressureX[g]! += x / length * weight;
    pressureY[g]! += y / length * weight;
    pressureCount[g]! += weight;
  }
  flank.fill(0, 0, n);
  if (!classic) updateFlanks(dots, s, groups, targets, dt);
  for (let g = 0; g < groups; g++) {
    const start = groupStart[g]!, end = groupStart[g + 1]!;
    const px = pressureX[g]!, py = pressureY[g]!, count = pressureCount[g]!;
    const dispersion = count ? Math.max(0, 1 - (classic ? Math.hypot(px, py) : Math.sqrt(px * px + py * py)) / count) : 0;
    const opposition = count * dispersion / 2;
    // Fade in between one and three effective opposing attackers.
    const strength = Math.max(0, Math.min(1, (opposition - 1) / 2));
    const desired = end - start >= COHESION.minFormationSize ? dispersion * strength : 0;
    const groupId = dots[members[start]!]!.id;
    for (let k = start; k < end; k++) {
      const dot = dots[members[k]!]!;
      dot.cohesionGroupId = groupId;
      const previous = dot.cohesionLoss ?? 0;
      const rate = desired > previous ? 1 / COHESION.buildSeconds : 1 / COHESION.recoverSeconds;
      const next = previous + Math.max(-dt * rate, Math.min(dt * rate, desired - previous));
      if (next > 0 || dot.cohesionLoss !== undefined) {
        dot.cohesionLoss = next;
      }
    }
  }
  return flank;
}
