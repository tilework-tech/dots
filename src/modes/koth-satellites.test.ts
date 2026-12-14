/**
 * King of the Hill with satellites (strategy prototype, `?procedural=koth-satellites`): a hill
 * worth full score, four small satellites worth a quarter each, sticky captures, and a
 * satellite whose holder's replacements march in over the map edge beside it.
 */
import { describe, expect, it } from 'vitest';
import { createMatchSimulation } from '../app/match';
import { proceduralMatchDefinition } from '../app/setup';
import type { CapturePoint, MatchDefinition, Simulation } from '../core/index';
import { cloneRuleset } from '../core/ruleset';
import { getMode, hasMode } from './registry';
import { SATELLITE_SCORE } from './koth-satellites';

const DT = 1 / 60;

function def(seed = 5): MatchDefinition {
  const built = proceduralMatchDefinition('koth-satellites', seed, 'medium');
  if (!built.ok) throw new Error(built.reason);
  return built.def;
}

function points(d: MatchDefinition): CapturePoint[] {
  return d.map!.entities.filter((e): e is CapturePoint => e.kind === 'capturePoint');
}

function spawnOf(d: MatchDefinition, side: string): { x: number; y: number } {
  return (d.map!.entities.find((e) => e.kind === 'spawnZone' && e.side === side) as { pos: { x: number; y: number } }).pos;
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Park `n` of `side`'s dots on `pos` (and every other dot far from it), then step `seconds`. */
function stand(sim: Simulation, side: string, n: number, pos: { x: number; y: number }): void {
  let placed = 0;
  for (const d of sim.dots) {
    if (d.side === side && placed < n) {
      d.pos = { x: pos.x + (placed % 2) * 1.5 - 0.75, y: pos.y + Math.floor(placed / 2) * 1.5 - 1.5 };
      d.target = null;
      d.waypoints = [];
      placed++;
    }
  }
}

function run(sim: Simulation, seconds: number): void {
  for (let t = 0; t < Math.round(seconds * 60); t++) sim.step(DT);
}

describe('koth-satellites mode', () => {
  it('is registered but only reachable by its own id (the menu lists the six shipped modes)', () => {
    expect(hasMode('koth-satellites')).toBe(true);
    expect(getMode('koth').objectivesFor).not.toBe(getMode('koth-satellites').objectivesFor);
  });

  it('lays out one hill and four smaller satellites, one per flank for each side, mirrored', () => {
    const d = def();
    const ps = points(d);
    const hill = ps.find((p) => p.id === 'hill')!;
    const sats = ps.filter((p) => p.id !== 'hill');
    expect(sats).toHaveLength(4);
    for (const s of sats) expect(s.radius).toBeLessThan(hill.radius);
    // Each satellite has a mirror twin through the hill.
    for (const s of sats) {
      expect(sats.some((t) => Math.abs(t.pos.x + s.pos.x - 2 * hill.pos.x) < 1e-6 && Math.abs(t.pos.y + s.pos.y - 2 * hill.pos.y) < 1e-6)).toBe(true);
    }
    // Each side has a satellite nearer its own base on each flank (north and south of the hill).
    for (const side of ['A', 'B']) {
      const home = spawnOf(d, side);
      const away = spawnOf(d, side === 'A' ? 'B' : 'A');
      const own = sats.filter((s) => dist(s.pos, home) < dist(s.pos, away));
      expect(own).toHaveLength(2);
      expect(own.filter((s) => s.pos.y < hill.pos.y)).toHaveLength(1);
    }
  });

  it('scores the hill at the full rate and each satellite at a quarter', () => {
    const d = def();
    const scoring = d.ruleset!.scoring!;
    expect(scoring.pointWeights?.hill ?? 1).toBe(1);
    for (const p of points(d).filter((p) => p.id !== 'hill')) expect(scoring.pointWeights?.[p.id]).toBe(SATELLITE_SCORE);
    expect(SATELLITE_SCORE).toBe(0.25);
  });

  it('keeps its weights and musters through a ruleset copy', () => {
    const r = def().ruleset!;
    expect(cloneRuleset(r)).toEqual(r);
  });

  it.each([[4, 4], [8, 4], [1, 16]])('post capture with a party of %i takes about %i seconds', (men, seconds) => {
    const { sim } = createMatchSimulation(def());
    const post = sim.capturePoints.find((p) => p.id !== 'hill')!;
    stand(sim, 'A', men, post.pos);
    run(sim, seconds - 0.1);
    expect(post.owner).toBeNull();
    run(sim, 0.2);
    expect(post.owner).toBe('A');
  });

  it('accrues a quarter rate per uncontested satellite on top of the hill', () => {
    const d = def();
    const { sim } = createMatchSimulation(d);
    for (const p of sim.capturePoints) if (p.id === 'hill' || dist(p.pos, spawnOf(d, 'A')) < dist(p.pos, spawnOf(d, 'B'))) p.owner = 'A';
    for (const dot of sim.dots) dot.pos = { ...spawnOf(d, dot.side) };
    const before = sim.getMatchStatus().scores.find((s) => s.side === 'A')!.score;
    run(sim, 1);
    const after = sim.getMatchStatus().scores.find((s) => s.side === 'A')!.score;
    expect(after - before).toBe(100 + 2 * 25);
  });

  it('marches a satellite holder’s replacements in over the edge beside it, and the rest from the rear', () => {
    const d = def();
    const sats = points(d).filter((p) => p.id !== 'hill');
    const north = sats.filter((s) => dist(s.pos, spawnOf(d, 'A')) < dist(s.pos, spawnOf(d, 'B'))).sort((a, b) => a.pos.y - b.pos.y)[0]!;
    const firstStand = (hold: boolean, contest: boolean): { x: number; y: number } => {
      const { sim } = createMatchSimulation(d);
      if (hold) sim.capturePoints.find((p) => p.id === north.id)!.owner = 'A';
      // A's army stands beside the satellite, B's at home (or one B man on the satellite).
      for (const dot of sim.dots) dot.pos = dot.side === 'A' ? { x: north.pos.x, y: north.pos.y + 40 } : { ...spawnOf(d, 'B') };
      for (const dot of sim.dots) { dot.target = null; dot.waypoints = []; }
      if (contest) sim.dots.find((x) => x.side === 'B')!.pos = { ...north.pos };
      sim.step(DT);
      const known = new Set(sim.dots.map((x) => x.id));
      sim.dots.find((x) => x.side === 'A')!.hp = 0;
      for (let t = 0; t < 60 * 10; t++) {
        sim.step(DT);
        const fresh = sim.dots.find((x) => !known.has(x.id));
        if (fresh) return { ...fresh.pos };
      }
      throw new Error('no replacement');
    };
    const viaSatellite = firstStand(true, false);
    expect(viaSatellite.y).toBeLessThan(0);
    expect(Math.abs(viaSatellite.x - north.pos.x)).toBeLessThan(12);
    const fromRear = firstStand(false, false);
    expect(fromRear.x).toBeLessThan(0);
    const cut = firstStand(true, true);
    expect(cut.x).toBeLessThan(0);
  });
});

describe('koth-satellites under dark fog', () => {
  it('keeps each satellite’s road and name on show, and nothing extra for other matches', async () => {
    const { musterLandmarks } = await import('../app/setup');
    const d = def();
    const marks = musterLandmarks(d);
    for (const p of points(d).filter((p) => p.id !== 'hill')) {
      const edge = { x: p.pos.x, y: p.pos.y < 100 ? 0 : 200 };
      expect(marks.some((m) => dist(m.pos, edge) <= m.radius)).toBe(true);
    }
    expect(marks.filter((m) => m.radius === 9)).toHaveLength(4);
    const koth = proceduralMatchDefinition('koth', 5, 'medium');
    if (!koth.ok) throw new Error(koth.reason);
    expect(musterLandmarks(koth.def)).toEqual([]);
  });
});

describe('koth-satellites contest by numbers', () => {
  /** Score A gains in one second holding the hill with `own` men on it against `foes`. */
  function hillGain(own: number, foes: number): number {
    const d = def();
    const { sim } = createMatchSimulation(d);
    const hill = sim.capturePoints.find((p) => p.id === 'hill')!;
    hill.owner = 'A';
    for (const dot of sim.dots) { dot.pos = { ...spawnOf(d, dot.side) }; dot.target = null; dot.waypoints = []; }
    const place = (side: string, n: number, dx: number) => sim.dots.filter((x) => x.side === side).slice(0, n)
      .forEach((x, i) => { x.pos = { x: hill.pos.x + dx, y: hill.pos.y - 6 + i * 1.6 }; });
    place('A', own, -4);
    place('B', foes, 4);
    // Make both sides' men on the hill unable to hurt each other for the measured second.
    for (const x of sim.dots) x.hp = 1e9;
    const score = () => sim.getMatchStatus().scores.find((s) => s.side === 'A')!.score;
    const before = score();
    run(sim, 1);
    return score() - before;
  }

  it('keeps paying the hill’s owner while it outnumbers the enemy on it', () => {
    expect(hillGain(5, 3)).toBe(100);
  });

  it('pauses the hill when the enemy matches or outnumbers its owner there', () => {
    expect(hillGain(3, 3)).toBe(0);
    expect(hillGain(2, 4)).toBe(0);
  });
});
