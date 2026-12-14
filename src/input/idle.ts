import { pointInRegion } from '../core/flag';
import type { ParticipantId } from '../core/matchdef';
import type { Simulation } from '../core/simulation';
import { distanceSq } from '../core/vec2';
import type { Vec2 } from '../core/vec2';
import { grabbable } from './order';

/** Snapshot the player's free troops. Use live objectives so a moving cart or flag takes its zone with it. */
export function idleUnitIds(sim: Simulation, owner: ParticipantId, world: { width: number; height: number }): number[] {
  const circles: { pos: Vec2; radius: number }[] = [
    ...sim.capturePoints, ...sim.villages.map(v => v.site), ...sim.payloads, ...sim.flags,
    ...sim.getEscortRings(),
  ];
  for (const dot of sim.dots) {
    if (dot.hp > 0 && dot.shield) circles.push({ pos: dot.pos, radius: dot.shield.radius });
  }
  // Ordinary terrain and invisible script triggers do not make a garrison.
  const goals = sim.regions.filter(r => r.marked || r.vantage !== undefined || sim.flags.some(f => f.goalRegionId === r.id));
  return sim.dots.filter(dot => {
    if (!grabbable(dot, owner) || dot.role === 'civilian' || dot.follower?.escort) return false;
    // A settled unit retains its target and can lunge in combat without marching.
    if ((dot.target !== null && !dot.arrived) || dot.watching?.following) return false;
    const p = dot.pos;
    if (p.x < 0 || p.y < 0 || p.x > world.width || p.y > world.height) return false;
    return !circles.some(c => distanceSq(p, c.pos) <= c.radius * c.radius)
      && !goals.some(r => pointInRegion(p, r));
  }).map(dot => dot.id);
}
