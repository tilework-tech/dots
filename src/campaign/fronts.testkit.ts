import type { Dot, Simulation, Vec2 } from '../core/index';

/** Seconds a threat must persist before it counts as a front (a passing scout is not one). */
const SETTLE = 2;
const THREAT_REACH = 60;
/** A front that lulls for less than this (seconds) and flares again at the same place is the same front. */
const LULL = 20;
/** Threats this close to a front's last place belong to it (an ambush clearing moved along its road is the same front). */
const SAME_PLACE = 60;
/** Mean speed (world units a second) above which a band is on the move rather than dug in. */
const MOVING = 2;

const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const centre = (points: readonly Vec2[]): Vec2 => ({
  x: points.reduce((s, p) => s + p.x, 0) / points.length,
  y: points.reduce((s, p) => s + p.y, 0) / points.length,
});

function groups<T extends object>(items: readonly T[], pos: (item: T) => Vec2, reach: number): T[][] {
  const rest = new Set(items);
  const out: T[][] = [];
  while (rest.size > 0) {
    const group = [rest.values().next().value!];
    rest.delete(group[0]!);
    for (let i = 0; i < group.length; i++) for (const other of rest) {
      if (distance(pos(group[i]!), pos(other)) > reach) continue;
      rest.delete(other);
      group.push(other);
    }
    out.push(group);
  }
  return out;
}

/** A place (held point or marked region) is threatened only by a band on the move; a party or cart by any band in reach. */
interface Stake { key: string; pos: Vec2; place?: true }
interface Front extends Stake { since: number; counted: boolean; seen: number }

/**
 * Counts the player's fronts: each separate stake of ours (a held point or marked region, a
 * party of civilians, a cart) that two or more enemy fighters are bearing down on. Several
 * enemy groups converging on one stake are one front. A fight a company walks into away from
 * every stake, or with a dug-in post beside a place, is the player's choice, not a front.
 * Sample it every tick; it looks twice a second.
 */
export class FrontObserver {
  private last = -Infinity;
  private live: Front[] = [];
  /** Every stake ever fought over: a stake attacked again after a lull is the same front. */
  private readonly history: Stake[] = [];
  /** When each front opened, in seconds. */
  readonly onsets: number[] = [];
  /** The most fronts open at once. */
  maxLive = 0;

  constructor(private readonly sim: Simulation, private readonly player = 'A', private readonly enemy = 'B') {}

  sample(): void {
    const time = this.sim.getElapsed();
    if (time - this.last < 0.5 - 1e-9) return;
    this.last = time;
    const ours = this.sim.dots.filter((d) => d.side === this.player);
    const stakes: Stake[] = [
      ...this.sim.capturePoints.filter((p) => p.owner === this.player).map((p) => ({ key: `point:${p.id}`, pos: p.pos, place: true as const })),
      ...this.sim.regions.filter((r) => r.owner === this.player && r.marked !== false).map((r) => ({ key: `region:${r.id}`, pos: r.pos, place: true as const })),
      ...this.sim.payloads.filter((p) => p.side === this.player).map((p) => ({ key: `cart:${p.id}`, pos: p.pos })),
      ...groups(ours.filter((d) => d.role === 'civilian'), (d: Dot) => d.pos, 40)
        .map((g) => ({ key: `party:${Math.min(...g.map((d) => d.id))}`, pos: centre(g.map((d) => d.pos)) })),
    ];
    const foes = this.sim.dots.filter((d) => d.side === this.enemy && d.role !== 'civilian' && d.wild !== true);
    const threatened: Stake[] = [];
    for (const band of groups(foes, (d: Dot) => d.pos, 12)) {
      if (band.length < 2) continue;
      const at = centre(band.map((d) => d.pos));
      const moving = band.reduce((n, d) => n + Math.hypot(d.vel.x, d.vel.y), 0) / band.length > MOVING;
      const target = stakes.filter((c) => (moving || c.place !== true) && distance(c.pos, at) <= THREAT_REACH).sort((a, b) => distance(a.pos, at) - distance(b.pos, at))[0];
      if (target !== undefined && !threatened.some((t) => t.key === target.key || distance(t.pos, target.pos) < SAME_PLACE)) threatened.push(target);
    }
    // A front keeps its identity while its stake moves (a party walking on) or shifts nearby (a clearing moved along its road).
    const same = (f: Stake, t: Stake): boolean => f.key === t.key || distance(f.pos, t.pos) < SAME_PLACE;
    const next: Front[] = threatened.map((t) => {
      const old = this.live.find((f) => same(f, t));
      return old === undefined ? { key: t.key, pos: t.pos, since: time, counted: false, seen: time } : { ...old, key: t.key, pos: t.pos, seen: time };
    });
    for (const front of next) if (!front.counted && time - front.since >= SETTLE) {
      front.counted = true;
      if (!this.history.some((h) => same(front, h))) this.onsets.push(front.since);
      this.history.push({ key: front.key, pos: front.pos });
    }
    const lulled = this.live.filter((f) => f.counted && time - f.seen < LULL && !next.some((n) => same(n, f)));
    this.live = [...next, ...lulled];
    this.maxLive = Math.max(this.maxLive, next.filter((f) => f.counted).length);
  }

  /** The most fronts that opened within any `window` seconds. */
  maxOpenedWithin(window = 20): number {
    return Math.max(0, ...this.onsets.map((start) => this.onsets.filter((t) => t >= start && t < start + window).length));
  }
}
