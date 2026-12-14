/**
 * Villages (on by default in every skirmish mode on a procedural map; off unless a match
 * definition carries `Tuning.villages`):
 * a few named places off the main objective that, once held, raise a company of fresh men
 * every `periodSeconds`. The company files out of the village and marches to its holder,
 * so it can be met on the road. Village men come on top of the reinforcement pool: their
 * deaths never draw on it.
 *
 * Village ownership is sticky (`captureSeconds` with a full crowd on it, frozen
 * while both sides stand in it).
 * A village nearer the enemy raises a bigger company for whoever holds it.
 *
 * This module holds the data shapes and the placement on a map; the per-tick rules run in
 * the simulation (`resolveVillages`).
 */

import { proceduralScale } from './procedural/generate';
import type { MapData } from './map';
import { capturePointsOf, flagsOf, obstaclesOf, payloadsOf, regionsOf, spawnZonesOf } from './map';
import type { SideId } from './matchdef';
import { NavGrid } from './navgrid';
import type { Vec2 } from './vec2';

export interface VillageSite {
  id: string;
  name: string;
  pos: Vec2;
  radius: number;
  /** Men in each company the village raises, by holding side. */
  company: Record<SideId, number>;
}

export interface VillageRules {
  sites: VillageSite[];
  /** Seconds a full crowd (`crowd` men or more) takes to take the village. */
  captureSeconds: number;
  /** Most men that count toward the capture clock. */
  crowd: number;
  /** Seconds between companies while held (and before the first). */
  periodSeconds: number;
}

/** A village's live state, read by the renderer and the AI. */
export interface VillageState {
  readonly site: VillageSite;
  owner: SideId | null;
  capturingSide: SideId | null;
  /** 0..1 toward `capturingSide` taking it. */
  progress: number;
  /** Seconds until the next company, while owned. */
  untilCompany: number;
  /** Both sides stand in it. */
  contested: boolean;
  /** Men still to come out of the village for the company now mustering, and for whom. */
  mustering: { side: SideId; left: number; wait: number } | null;
  /**
   * The village has changed hands at least once, so on a hidden map every side knows where it
   * is and who holds it from then on (the ground round it stays as scouted as it was).
   */
  revealed: boolean;
}

export const VILLAGE_RADIUS = 11;
const VILLAGE_CAPTURE_SECONDS = 4;
export const VILLAGE_DEFAULTS = { captureSeconds: VILLAGE_CAPTURE_SECONDS, crowd: 6, periodSeconds: 30 } as const;

export function cloneVillageRules(rules: VillageRules): VillageRules {
  return { ...rules, sites: rules.sites.map((s) => ({ ...s, pos: { ...s.pos }, company: { ...s.company } })) };
}

const NAMES = ['Ashby', 'Brockley', 'Coldharbour', 'Dunmere', 'Elstow', 'Fernhill', 'Gorsey', 'Hatherden', 'Ivyford', 'Kettleby', 'Larkbarrow', 'Marden', 'Netherby', 'Oakhanger', 'Pellow', 'Quarley', 'Rushden', 'Sallowfield', 'Thrup', 'Wickham'];

const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
const q8 = (v: number): number => Math.round(v * 8) / 8;

/**
 * The company size for a holder: 2 men at a village beside its own base, up to 6 at one
 * beside the enemy's. `f` is the share of the base-to-base trip the village lies along.
 */
export function companySize(pos: Vec2, own: Vec2, enemy: Vec2): number {
  const a = dist(pos, own);
  const f = a / (a + dist(pos, enemy));
  return Math.max(2, Math.min(6, Math.round(2 + 8 * (f - 0.25))));
}

/** The village counts a match can be set up with (each side gets half), and the default. */
export const VILLAGE_COUNTS = [0, 2, 4, 6, 8] as const;
export type VillageCount = (typeof VILLAGE_COUNTS)[number];
export const DEFAULT_VILLAGE_COUNT: VillageCount = 4;

/** A count from untrusted input (a room frame, a saved setting), or `null` when it is not one of {@link VILLAGE_COUNTS}. */
export function parseVillageCount(value: unknown): VillageCount | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return VILLAGE_COUNTS.includes(n as VillageCount) ? (n as VillageCount) : null;
}

/** Shortest distance from `p` to the polyline `path`. */
function distToPath(p: Vec2, path: readonly Vec2[]): number {
  if (path.length === 1) return dist(p, path[0]!);
  let best = Infinity;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = dx * dx + dy * dy;
    const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len));
    best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }
  return best;
}

/**
 * `count / 2` rotationally symmetric pairs of villages on a two-side map (fixed or
 * procedural): each site has its twin at the 180° turn about the map's centre, so both sides
 * have the same trip to each pair. In order: a "near" pair (each side has one in its own
 * quarter), a "middle" pair nearer the centre line on the other flank, then a pair on each
 * flank's remaining open quarter. Sites keep clear of the bases, every objective (points,
 * flags and their goals, the cart's route) and blocked ground, and are reachable from both
 * bases. Prefers the generator's own villages (their labels), else open reachable ground.
 * Fewer pairs come back when the map has no room for more. Pure and deterministic in the map.
 */
export function placeVillages(map: MapData, sides: readonly [SideId, SideId] = ['A', 'B'], count: number = DEFAULT_VILLAGE_COUNT, flanks = false, barrierX?: number): VillageSite[] {
  const pairs = Math.floor(count / 2);
  if (pairs <= 0) return [];
  const { width: W, height: H } = map.bounds;
  const labelOffset = 22 * proceduralScale(map);
  const zones = spawnZonesOf(map);
  const homeA = zones.find((z) => z.side === sides[0])?.pos;
  const homeB = zones.find((z) => z.side === sides[1])?.pos;
  if (homeA === undefined || homeB === undefined) return [];
  const grid = new NavGrid({ width: W, height: H, obstacles: obstaclesOf(map), cellSize: 1 });
  const home = grid.componentAt(homeA);
  if (grid.componentAt(homeB) !== home) return [];
  const setup = barrierX === undefined ? null : new NavGrid({ width: W, height: H, obstacles: obstaclesOf(map), barrierX });
  const reachable = (p: Vec2) => {
    if (!setup || barrierX === undefined) return true;
    return Math.abs(p.x - barrierX) > VILLAGE_RADIUS + 1 &&
      setup.componentAt(p) === setup.componentAt(p.x < barrierX ? homeA : homeB);
  };
  const points = capturePointsOf(map).map((p) => p.pos);
  const flags = flagsOf(map);
  const goalIds = new Set(flags.map((f) => f.goalRegionId));
  const goals = regionsOf(map).filter((r) => goalIds.has(r.id));
  const routes = payloadsOf(map).map((p) => p.path);
  const clearOfObjectives = (p: Vec2): boolean =>
    points.every((c) => dist(c, p) > 34) &&
    flags.every((f) => dist(f.home, p) > 34) &&
    goals.every((g) => dist(g.pos, p) > 24 + (g.shape === 'circle' ? g.radius : Math.hypot(g.width, g.height) / 2)) &&
    routes.every((r) => distToPath(p, r) > 20);
  const rot = (p: Vec2): Vec2 => ({ x: q8(W - p.x), y: q8(H - p.y) });
  const open = (p: Vec2): boolean => {
    if (!reachable(p) || grid.isBlockedAt(p) || grid.componentAt(p) !== home) return false;
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2;
      const q = { x: p.x + Math.cos(a) * 4, y: p.y + Math.sin(a) * 4 };
      if (grid.isBlockedAt(q)) return false;
    }
    return true;
  };
  if (flanks) {
    // Each site costs a detour off the road. Both sides play the same course once,
    // so a site's company must be worth the same to either colour.
    const sites: VillageSite[] = [];
    const targets = [[0.27, 0.18], [0.59, 0.81], [0.08, 0.79], [0.72, 0.16],
      [0.16, 0.84], [0.49, 0.17], [0.78, 0.83], [0.1, 0.13]] as const;
    const candidates: Vec2[] = [];
    for (let y = 20; y <= H - 20; y += 5) {
      if (Math.abs(y - H / 2) < 0.18 * H) continue;
      for (let x = 20; x <= W - 20; x += 5) {
        const p = { x, y };
        if (open(p) && clearOfObjectives(p) && Math.min(dist(p, homeA), dist(p, homeB)) > 45) candidates.push(p);
      }
    }
    for (const [tx, ty] of targets.slice(0, count)) {
      const target = { x: W * tx, y: H * ty };
      // Reserve the first pair for opposite sides. The narrow approach may
      // have room for only one village before the first fortification.
      const pos = candidates.filter(p => (barrierX === undefined || sites.length >= 2 || (p.x < barrierX) === (sites.length === 0)) && sites.every(s => dist(s.pos, p) >= 40 && dist(rot(s.pos), p) > 8))
        .sort((a, b) => dist(a, target) - dist(b, target))[0];
      if (!pos) break;
      sites.push({ id: `village-${sites.length}`, name: NAMES[sites.length]!, pos, radius: VILLAGE_RADIUS,
        company: { [sides[0]]: 4, [sides[1]]: 4 } });
    }
    return sites;
  }
  const fits = (p: Vec2): boolean =>
    p.x > 16 && p.y > 16 && p.y < H - 16 && p.x < W / 2 - 18 && open(p) && open(rot(p)) &&
    clearOfObjectives(p) && clearOfObjectives(rot(p)) &&
    Math.min(dist(p, homeA), dist(p, homeB), dist(rot(p), homeA), dist(rot(p), homeB)) > 50;

  const candidates: { pos: Vec2; name: string | null }[] = [];
  for (const s of map.presentation?.scenery ?? []) {
    if (s.kind !== 'label' || !NAMES.includes(s.text)) continue;
    const pos = { x: q8(s.pos.x), y: q8(s.pos.y + labelOffset) };
    if (pos.x < W / 2 && fits(pos)) candidates.push({ pos, name: s.text });
  }
  for (let y = 20; y <= H - 20; y += 6) {
    for (let x = 20; x < W / 2 - 18; x += 6) {
      const pos = { x, y };
      if (fits(pos)) candidates.push({ pos, name: null });
    }
  }
  if (candidates.length === 0) return [];
  // The side of the lane the near village sits on alternates with the map, so the pairs vary.
  const flank = (homeA.y + points.reduce((a, p) => a + p.y, 0)) % 2 < 1 ? 1 : -1;
  const yOf = (t: number): number => H / 2 + flank * t * H;
  const targets: Vec2[] = [
    { x: homeA.x + 0.2 * W, y: yOf(0.3) },
    { x: 0.4 * W, y: yOf(-0.3) },
    { x: homeA.x + 0.15 * W, y: yOf(-0.38) },
    { x: 0.42 * W, y: yOf(0.38) },
  ];
  const pick = (target: Vec2, avoid: readonly Vec2[], gap: number): { pos: Vec2; name: string | null } | null => {
    let best: { pos: Vec2; name: string | null } | null = null;
    let bestScore = Infinity;
    for (const c of candidates) {
      if (avoid.some((a) => dist(a, c.pos) < gap || dist(rot(a), c.pos) < gap)) continue;
      const score = dist(c.pos, target) - (c.name === null ? 0 : 25);
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    return best;
  };
  const chosen: { pos: Vec2; name: string | null }[] = [];
  for (let i = 0; i < Math.min(pairs, targets.length); i++) {
    const avoid = chosen.map((c) => c.pos);
    // The first two pairs keep the wide spacing; later pairs may sit closer when the map is tight.
    const gaps = i < 2 ? [60] : [60, 48, 38];
    let next: { pos: Vec2; name: string | null } | null = null;
    for (const gap of gaps) if ((next = pick(targets[i]!, avoid, gap)) !== null) break;
    if (next === null) break;
    chosen.push(next);
  }
  // Company sizes read off bases made exactly symmetric (the mean of each base and the other's
  // twin), so a fixed map whose bases sit a little off the turn still gives each twin's holder the same.
  const fairA = { x: (homeA.x + W - homeB.x) / 2, y: (homeA.y + H - homeB.y) / 2 };
  const fairB = rot(fairA);
  const sites: VillageSite[] = [];
  let nameAt = Math.floor((homeA.y * 7 + W) % NAMES.length);
  const taken = new Set((map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'label' ? [s.text] : [])));
  const freshName = (): string => {
    while (taken.has(NAMES[nameAt % NAMES.length]!)) nameAt++;
    const n = NAMES[nameAt++ % NAMES.length]!;
    taken.add(n);
    return n;
  };
  chosen.forEach((c, i) => {
    const kind = ['near', 'mid', 'flank', 'far'][i]!;
    for (const [pos, suffix] of [[c.pos, 'a'], [rot(c.pos), 'b']] as const) {
      const label = (map.presentation?.scenery ?? []).find((s) => s.kind === 'label' && NAMES.includes(s.text) && dist({ x: s.pos.x, y: s.pos.y + labelOffset }, pos) < 3);
      const ownName = label?.kind === 'label' ? label.text : freshName();
      sites.push({
        id: `village-${kind}-${suffix}`,
        name: ownName,
        pos: { x: q8(pos.x), y: q8(pos.y) },
        radius: VILLAGE_RADIUS,
        company: barrierX === undefined
          ? { [sides[0]]: companySize(pos, fairA, fairB), [sides[1]]: companySize(pos, fairB, fairA) }
          : { [sides[0]]: 4, [sides[1]]: 4 },
      });
    }
  });
  return sites;
}

/**
 * The map's scenery with the villages drawn in: the generator's own name labels for these
 * villages go (the village draws its name), and a site on open ground gets a few cottages
 * round its edge so it reads as a place. Cottages are walkable scenery, so routes do not change.
 */
export function withVillageScenery(map: MapData, sites: readonly VillageSite[]): MapData {
  const presentation = map.presentation;
  if (presentation === undefined) return map;
  const names = new Set(sites.map((s) => s.name));
  const houses = obstaclesOf(map).filter((o) => o.appearance === 'warehouse');
  const scenery = presentation.scenery.filter((s) => s.kind !== 'label' || !names.has(s.text));
  for (const site of sites) {
    if (houses.some((h) => dist(h.pos, site.pos) < site.radius + 6)) continue;
    for (const [dx, dy, w, h] of [[-7, -5, 4, 3], [6, -6, 3.5, 3], [-2, 7, 4.5, 3]] as const) {
      scenery.push({ kind: 'cottage', pos: { x: q8(site.pos.x + dx), y: q8(site.pos.y + dy) }, width: w, height: h });
    }
  }
  return { ...map, presentation: { ...presentation, scenery } };
}
