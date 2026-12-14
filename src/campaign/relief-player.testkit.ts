/**
 * A scripted player's hand on the relief finale (see `relief.ts`), for the mission suites:
 * the relief comes on standing at our edge, the player's to lead, so a test player must lead
 * it as a person would — on to their camp, fighting through whatever of theirs it meets.
 */

import type { Simulation, Vec2 } from '../core/index';
import type { MoveOrder } from '../input/order';

/** How often the relief's orders are renewed. */
const EVERY_TICKS = 30;
/** How far from the relief, or round their camp, an enemy soldier draws the relief's order. */
const REACH = 30;

export class ReliefLead {
  /** The relief: our dots that came on the tick their camp opened to us. */
  readonly ids = new Set<number>();
  private known = new Set<number>();
  private up = false;
  private tick = 0;

  constructor(private readonly campId: string) {}

  /** Call once per tick, before the frame runs: notes the relief when it comes on and leads it on to the camp. */
  update(sim: Simulation, order: (o: MoveOrder) => void): void {
    const camp = sim.capturePoints.find((p) => p.id === this.campId)!;
    const fresh = sim.dots.filter((d) => d.side === 'A' && !this.known.has(d.id));
    for (const d of fresh) this.known.add(d.id);
    const open = Array.isArray(camp.capturableBy) && camp.capturableBy.includes('A');
    if (!this.up && open && this.tick > 0) {
      this.up = true;
      for (const d of fresh) this.ids.add(d.id);
      if (this.ids.size === 0) throw new Error(`The camp '${this.campId}' opened with no relief coming on`);
    }
    if (this.up && this.tick % EVERY_TICKS === 0) {
      const relief = sim.dots.filter((d) => this.ids.has(d.id));
      if (relief.length > 0) {
        const centre = { x: relief.reduce((s, d) => s + d.pos.x, 0) / relief.length, y: relief.reduce((s, d) => s + d.pos.y, 0) / relief.length };
        order({ owner: 'A', selection: { kind: 'ids', ids: relief.map((d) => d.id) }, path: [nearestEnemy(sim, centre) ?? nearestEnemy(sim, camp.pos) ?? { ...camp.pos }] });
      }
    }
    this.tick++;
  }
}

/** The nearest of the enemy's soldiers to `from` within reach of it, if any. */
function nearestEnemy(sim: Simulation, from: Vec2): Vec2 | null {
  let best: Vec2 | null = null;
  let bestD = REACH;
  for (const d of sim.dots) {
    if (d.side !== 'B' || d.role === 'civilian') continue;
    const dist = Math.hypot(d.pos.x - from.x, d.pos.y - from.y);
    if (dist < bestD) [best, bestD] = [d.pos, dist];
  }
  return best === null ? null : { x: best.x, y: best.y };
}
