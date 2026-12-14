import type { Dot } from './dot';
import type { Vec2 } from './vec2';
import { cellKey } from './cell-key';
import { SpatialGrid } from './spatial-grid';

export const ENGAGEMENT = { forwardSpeed: 0.5, sidewaysSpeed: 0.25, releaseSeconds: 0.45 } as const;

/** Working storage for {@link updateEngagement}, reused across calls. */
export class EngagementScratch {
  readonly grid = new SpatialGrid();
}

/** Snapshot contacts before steering, so movement order cannot change who is engaged. */
export function updateEngagement(dots: readonly Dot[], contactGap: number, dt: number, scratch: EngagementScratch = new EngagementScratch()): void {
  let diameter = 0;
  for (const d of dots) diameter = Math.max(diameter, d.radius * 2);
  const cell = Math.max(0.001, diameter + contactGap);
  const grid = scratch.grid;
  grid.reset();
  for (let i = 0; i < dots.length; i++) {
    const d = dots[i]!;
    grid.add(cellKey(Math.floor(d.pos.x / cell), Math.floor(d.pos.y / cell)), i);
  }
  grid.finish();
  const items = grid.items;
  for (const d of dots) {
    // A civilian is a non-combatant: it neither induces nor suffers contact
    // resistance, so it is invisible to the engagement (melee-stick) system.
    if (d.role === 'civilian') continue;
    const cx = Math.floor(d.pos.x / cell), cy = Math.floor(d.pos.y / cell);
    let nearest: Dot | undefined, best = Infinity;
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) {
      const slot = grid.find(cellKey(cx + x, cy + y));
      if (slot < 0) continue;
      for (let k = grid.start(slot), end = grid.end(slot); k < end; k++) {
        const enemy = dots[items[k]!]!;
        if (enemy.side === d.side) continue;
        if (enemy.role === 'civilian') continue; // no one is engaged by a non-combatant
        const distance = Math.hypot(enemy.pos.x - d.pos.x, enemy.pos.y - d.pos.y);
        if (distance > d.radius + enemy.radius + contactGap) continue;
        if (distance < best || (distance === best && enemy.id < nearest!.id)) {
          nearest = enemy;
          best = distance;
        }
      }
    }
    if (nearest) {
      const nx = best > 0 ? (nearest.pos.x - d.pos.x) / best : d.id < nearest.id ? 1 : -1;
      const ny = best > 0 ? (nearest.pos.y - d.pos.y) / best : 0;
      const engagement = d.engagement;
      if (engagement === undefined) {
        d.engagement = { remaining: ENGAGEMENT.releaseSeconds, normal: { x: nx, y: ny } };
      } else {
        engagement.remaining = ENGAGEMENT.releaseSeconds;
        engagement.normal.x = nx;
        engagement.normal.y = ny;
      }
    } else if (d.engagement) {
      d.engagement.remaining = Math.max(0, d.engagement.remaining - dt);
      if (d.engagement.remaining === 0) delete d.engagement;
    }
  }
}

/** Clamp inward and tangential speed, including existing momentum. Away orders stay responsive. */
export function engagedVelocity(dot: Dot, velocity: Vec2, desired: Vec2, maxSpeed: number): Vec2 {
  const contact = dot.engagement;
  if (!contact) return velocity;
  const n = contact.normal;
  const desiredNormal = desired.x * n.x + desired.y * n.y;
  // A deliberate retreat cone, rather than a tiny outward component bypassing friction.
  if (desiredNormal < -0.25 * Math.hypot(desired.x, desired.y)) return velocity;
  const weight = contact.remaining / ENGAGEMENT.releaseSeconds;
  const forward = maxSpeed * (1 - weight * (1 - ENGAGEMENT.forwardSpeed));
  const sideways = maxSpeed * (1 - weight * (1 - ENGAGEMENT.sidewaysSpeed));
  const normal = Math.min(forward, velocity.x * n.x + velocity.y * n.y);
  const tangent = Math.max(-sideways, Math.min(sideways, -velocity.x * n.y + velocity.y * n.x));
  return { x: n.x * normal - n.y * tangent, y: n.y * normal + n.x * tangent };
}

/** {@link engagedVelocity} of the velocity `(vx, vy)`, written into `out` (and returned). */
export function engagedVelocityInto(dot: Dot, vx: number, vy: number, desired: Vec2, maxSpeed: number, out: Vec2): Vec2 {
  const contact = dot.engagement;
  out.x = vx;
  out.y = vy;
  if (!contact) return out;
  const n = contact.normal;
  const desiredNormal = desired.x * n.x + desired.y * n.y;
  if (desiredNormal < -0.25 * Math.hypot(desired.x, desired.y)) return out;
  const weight = contact.remaining / ENGAGEMENT.releaseSeconds;
  const forward = maxSpeed * (1 - weight * (1 - ENGAGEMENT.forwardSpeed));
  const sideways = maxSpeed * (1 - weight * (1 - ENGAGEMENT.sidewaysSpeed));
  const normal = Math.min(forward, vx * n.x + vy * n.y);
  const tangent = Math.max(-sideways, Math.min(sideways, -vx * n.y + vy * n.x));
  out.x = n.x * normal - n.y * tangent;
  out.y = n.y * normal + n.x * tangent;
  return out;
}
