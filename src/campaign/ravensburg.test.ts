import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { pointInRegion } from '../core/index';
import type { AiTier, MatchResult, Region, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'ravensburg';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 6;
const GAOLS = ['gaol', 'bridewell', 'guildhall', 'stockade'];

function entity(id: string): { pos: Vec2 } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Ravensburg map has no entity '${id}'`);
  return found as { pos: Vec2 };
}
const region = (id: string): Region => entity(id) as unknown as Region;
/** A region grown by a dot's breadth on every side, for the first frame's jostling. */
function near(p: Vec2, id: string): boolean {
  const r = region(id);
  return pointInRegion(p, r.shape === 'circle' ? { ...r, radius: r.radius + 4 } : { ...r, width: r.width + 8, height: r.height + 8 });
}
/** Where the barracks' companies first stand: beyond the east edge, by the east gate they then walk in through. */
function beyondEastGate(p: Vec2): boolean {
  const gate = region('east-gate');
  return p.x > 440 && Math.abs(p.y - gate.pos.y) <= 24;
}
const soldiers = (sim: Simulation, side: 'A' | 'B') => sim.dots.filter((d) => d.side === side && d.role !== 'civilian');

/** The objective line's counters as the HUD shows them. */
function shownCounts(sim: Simulation): string {
  const mission = sim.getMatchStatus().objective;
  return hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, mission }).mission?.progress ?? '';
}
/** The "out n" tally on the objective line, if shown, and any target shown with it. */
function outCount(shown: string): { done: number; target: number | null } | null {
  const m = /out (\d+)(?: \/ (\d+))?/.exec(shown);
  return m === null ? null : { done: Number(m[1]), target: m[2] === undefined ? null : Number(m[2]) };
}

type Plan = 'split' | 'blob' | 'north' | 'flee' | 'idle';
const NORTH = ['gaol', 'guildhall'];
const SOUTH = ['bridewell', 'stockade'];

interface Recording {
  result: MatchResult | null;
  /** Seconds the match ran. */
  seconds: number;
  /** Each break: the gaol and the tick it fell. */
  breaks: { gaol: string; at: number }[];
  /** Every dot of either side that came on after the start: where and when it was first seen. */
  comers: { side: string; id: number; at: number; pos: Vec2 }[];
  /** Whether a broken gaol ever changed hands again. */
  relocked: boolean;
  /** Whether an enemy ever stood in a broken gaol's yard. */
  enemyInBroken: boolean;
  /** Every counter the objective line showed, and the last. */
  counts: Set<string>;
  last: string;
  /** Our soldiers on the field at the start, and the most at once. */
  start: number;
  peak: number;
}

/**
 * Play Ravensburg headlessly against the AI. Every half second each of ours goes for the
 * nearest enemy within 16, or else for its plan's next gaol not yet broken; once every gaol
 * the plan means to break is open, everyone makes for the west gate:
 * - `split`: the two companies keep to their own streets — the north company the town gaol
 *   then the guildhall cells, the south company the bridewell then the stockade — and the
 *   freed join the company on their side of the town; a company whose street is done goes
 *   to the other street's gaol still shut.
 * - `blob`: the whole party as one body, the nearest gaols first.
 * - `north`: the whole party up the north street and no further, held at the town gaol.
 * - `flee`: the starting party makes for the west gate at once.
 * - `idle`: no orders at all.
 */
function play(plan: Plan, tier: AiTier = 'easy', watch?: (sim: Simulation) => void, scenario = getScenario(ID)!): Recording {
  const def = scenarioMatchDefinition(scenario, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const owner = (id: string) => sim.capturePoints.find((p) => p.id === id)!.owner;
  const known = new Set(sim.dots.map((d) => d.id));
  const side = new Map<number, 'north' | 'south'>();
  const rec: Recording = { result: null, seconds: 0, breaks: [], comers: [], relocked: false, enemyInBroken: false, counts: new Set(), last: '', start: soldiers(sim, 'A').length, peak: 0 };
  const shut = (g: string) => owner(g) !== 'A';
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan !== 'idle' && t % 30 === 0) {
      for (const d of soldiers(sim, 'A')) {
        if (!side.has(d.id)) side.set(d.id, d.pos.y < 131 ? 'north' : 'south');
        const mine = side.get(d.id) === 'north' ? NORTH : SOUTH;
        const theirs = side.get(d.id) === 'north' ? SOUTH : NORTH;
        const next =
          plan === 'split' ? mine.find(shut) ?? theirs.find(shut)
          : plan === 'blob' ? ['gaol', 'bridewell', 'guildhall', 'stockade'].find(shut)
          : plan === 'north' ? 'gaol'
          : undefined;
        const goal = next === undefined ? entity('west-gate').pos : entity(next).pos;
        let to = goal;
        let best = 16;
        for (const e of sim.dots) {
          const dist = Math.hypot(e.pos.x - d.pos.x, e.pos.y - d.pos.y);
          if (e.side === 'B' && e.role !== 'civilian' && dist < best) {
            best = dist;
            to = e.pos;
          }
        }
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [d.id] }, path: [to] });
      }
    }
    driver.runFrame(sim, DT, 1);
    for (const d of sim.dots) {
      if (known.has(d.id)) continue;
      known.add(d.id);
      rec.comers.push({ side: d.side, id: d.id, at: t, pos: { ...d.pos } });
    }
    for (const g of GAOLS) {
      const ours = owner(g) === 'A';
      const wasBroken = rec.breaks.some((b) => b.gaol === g);
      if (ours && !wasBroken) rec.breaks.push({ gaol: g, at: t });
      if (!ours && wasBroken) rec.relocked = true;
      if (wasBroken && soldiers(sim, 'B').some((d) => near(d.pos, `${g}-yard`))) rec.enemyInBroken = true;
    }
    rec.last = shownCounts(sim);
    rec.counts.add(rec.last);
    rec.peak = Math.max(rec.peak, soldiers(sim, 'A').length);
    watch?.(sim);
  }
  rec.result = sim.getMatchResult();
  rec.seconds = sim.getElapsed();
  return rec;
}

/** The "carted off n / limit" tally on the objective line, if shown. */
function cartedCount(shown: string): { done: number; target: number } | null {
  const m = /carted off (\d+) \/ (\d+)/.exec(shown);
  return m === null ? null : { done: Number(m[1]), target: Number(m[2]) };
}

const played = new Map<string, Recording>();
function game(plan: Plan, tier: AiTier): Recording {
  const key = `${plan}/${tier}`;
  if (!played.has(key)) played.set(key, play(plan, tier));
  return played.get(key)!;
}

describe('Ravensburg mission', { timeout: 150_000 }, () => {
  it('is won once both companies break their streets\' gaols open and everyone still standing is out by the west gate', () => {
    const rec = game('split', 'easy');

    expect(rec.result).toEqual({ winner: 'A', reason: 'brokeOut' });
    expect(outCount(rec.last)!.done).toBeGreaterThan(0);
  });

  it('is lost when the starting party simply leaves with the gaols still shut', () => {
    const flee = game('flee', 'medium');

    expect(flee.result).toEqual({ winner: 'B', reason: 'tooFewOut' });
    expect(outCount(flee.last)!.done).toBeGreaterThan(0);
  });

  it('is lost on medium within ninety seconds when nobody moves: the shut gaols cart too many of ours away', () => {
    const idle = game('idle', 'medium');

    expect(idle.result).toEqual({ winner: 'B', reason: 'cartedOff' });
    expect(idle.seconds).toBeLessThanOrEqual(90);
  });

  it('is lost on medium by the whole party going round the gaols as one body', () => {
    expect(game('blob', 'medium').result?.winner).toBe('B');
  });

  it('is lost on medium by holding one street: the gaols on the other cart ours away', () => {
    expect(game('north', 'medium').result).toEqual({ winner: 'B', reason: 'cartedOff' });
  });

  it('shows the carted-off tally and its limit from the start, one load from each gaol still shut, so every gaol broken slows it', () => {
    const idle = [...game('idle', 'medium').counts].map(cartedCount);
    const split = [...game('split', 'easy').counts].map(cartedCount);

    expect(idle[0]).toMatchObject({ done: 0 });
    expect(idle.every((c) => c !== null && c.target === idle[0]!.target)).toBe(true);
    // Idle, all four gaols cart every beat; once a company has broken a gaol, beats add fewer.
    const steps = (cs: ({ done: number } | null)[]) => cs.flatMap((c, i) => (i > 0 && c !== null && cs[i - 1] !== null ? [c.done - cs[i - 1]!.done] : [])).filter((d) => d > 0);
    expect(steps(idle).every((d) => d === GAOLS.length)).toBe(true);
    expect(steps(split).some((d) => d < GAOLS.length)).toBe(true);
  });

  it('sends the barracks companies into the half of the town that holds fewer of ours', () => {
    const north = game('north', 'medium');
    const company = north.comers.filter((c) => c.side === 'B' && beyondEastGate(c.pos) && c.at >= 15.5 * 60 && c.at < 17 * 60).map((c) => c.id);
    let south = false;
    play('north', 'medium', (sim) => {
      if (sim.dots.some((d) => company.includes(d.id) && pointInRegion(d.pos, region('south-town')))) south = true;
    });

    expect(company.length).toBeGreaterThan(0);
    expect(south).toBe(true);
  });

  it('frees prisoners in each gaol as it is broken, who join the party, so it grows past its starting size', () => {
    const { breaks, comers, start, peak } = game('split', 'easy');
    const freedAt = (b: { at: number }) => comers.filter((c) => c.side === 'A' && c.at >= b.at && c.at <= b.at + 120);

    expect(breaks).toHaveLength(4);
    for (const b of breaks) {
      expect(freedAt(b).some((c) => near(c.pos, `${b.gaol}-yard`)), b.gaol).toBe(true);
      for (const c of freedAt(b)) expect(breaks.some((o) => near(c.pos, `${o.gaol}-yard`)), b.gaol).toBe(true);
    }
    expect(peak).toBeGreaterThan(start);
  });

  it('takes orders from the freed prisoners', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'easy', objectivesFor: objectivesForDef(def) }));
    const party = new Set(soldiers(sim, 'A').map((d) => d.id));
    const target = entity('spire').pos;
    // Cut the town gaol's guard down by hand, so the party walks in and breaks it.
    for (const d of sim.dots) if (d.side === 'B' && near(d.pos, 'gaol-yard')) d.hp = 0;
    let ordered: number | undefined;
    let left: number | undefined;
    let freedAt = -1;
    let reached = false;
    for (let t = 0; t < 90 * 60 && !(freedAt >= 0 && t > freedAt + 30 * 60) && sim.getMatchResult() === null; t++) {
      if (t % 30 === 0 && freedAt < 0) {
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...party] }, path: [entity('gaol').pos] });
      }
      const freed = soldiers(sim, 'A').filter((d) => !party.has(d.id));
      if (freedAt < 0 && freed.length >= 2) {
        expect(sim.capturePoints.find((p) => p.id === 'gaol')!.owner).toBe('A');
        freedAt = t;
        [ordered, left] = [freed[0]!.id, freed[1]!.id];
        driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [ordered] }, path: [target] });
      }
      driver.runFrame(sim, DT, 1);
      const p = sim.dots.find((d) => d.id === ordered);
      if (p !== undefined && Math.hypot(p.pos.x - target.x, p.pos.y - target.y) < 8) reached = true;
    }

    expect(freedAt).toBeGreaterThanOrEqual(0);
    expect(reached).toBe(true);
    const stayed = sim.dots.find((d) => d.id === left);
    if (stayed !== undefined) expect(Math.hypot(stayed.pos.x - target.x, stayed.pos.y - target.y)).toBeGreaterThan(30);
  });

  it('breaks a gaol for good, though the enemy comes back into its yard', () => {
    const { relocked, enemyInBroken } = game('split', 'easy');

    expect(enemyInBroken).toBe(true);
    expect(relocked).toBe(false);
  });

  it('draws a counter-attack out of the barracks gate at each break', () => {
    const { breaks, comers } = game('split', 'easy');

    for (const b of breaks) {
      const sent = comers.filter((c) => c.side === 'B' && c.at >= b.at && c.at <= b.at + 10 && beyondEastGate(c.pos));
      expect(sent.length, b.gaol).toBeGreaterThan(0);
    }
  });

  it('turns the watch out of the cathedral door onto the square, across the way back, once every gaol is open', () => {
    const { breaks, comers } = game('split', 'easy');
    const last = Math.max(...breaks.map((b) => b.at));

    expect(comers.some((c) => c.side === 'B' && c.at >= last && c.at <= last + 2 && near(c.pos, 'cathedral-door'))).toBe(true);
    expect(comers.some((c) => c.side === 'B' && c.at < last && (near(c.pos, 'square') || near(c.pos, 'cathedral-door')))).toBe(false);
  });

  it('tallies those out by the west gate on the objective line from none at the start, with no number to reach', () => {
    const shown = [...game('split', 'easy').counts].map(outCount).filter((c) => c !== null);

    expect(shown.length).toBeGreaterThan(0);
    expect(shown.some((c) => c.done === 0)).toBe(true);
    expect(shown.some((c) => c.done > 0)).toBe(true);
    expect(shown.every((c) => c.target === null)).toBe(true);
  });

  it('digs every gaol still standing in deeper as the night goes on', () => {
    // Watched with the cart tally's loss set aside, so the night runs long enough to see it.
    const base = getScenario(ID)!;
    const scenario = { ...base, ruleset: { ...base.ruleset, triggers: base.ruleset.triggers.filter((t) => t.id !== 'd-carted') } };
    const seen: Record<string, number[]> = Object.fromEntries(GAOLS.map((g) => [g, []]));
    let tick = 0;
    play('idle', 'medium', (sim) => {
      tick++;
      if ([45, 75, 135].some((s) => tick === s * 60)) for (const g of GAOLS) seen[g]!.push(soldiers(sim, 'B').filter((d) => d.guard !== undefined && near(d.pos, `${g}-yard`)).length);
    }, scenario);

    for (const g of GAOLS) {
      const [before, first, second] = seen[g]!;
      expect(first!, g).toBeGreaterThan(before!);
      expect(second!, g).toBeGreaterThan(first!);
    }
  });

  it('keeps a decision coming: first contact within fifteen seconds and no more than twenty seconds between prompts', () => {
    let observer: PaceObserver | null = null;
    play('split', 'easy', (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
      observer.sample();
    });
    const metrics = observer!.finish();

    expect(metrics.firstContactSeconds ?? Infinity).toBeLessThanOrEqual(15);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  it('frees prisoners who take orders and, until given one, walk after the nearest raiding party', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'easy');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'easy', objectivesFor: objectivesForDef(def) }));
    const raiders = new Set(soldiers(sim, 'A').map((d) => d.id));
    const gaolBroken = () => sim.capturePoints.find((p) => p.id === 'gaol')!.owner === 'A';
    let t = 0;
    // The whole party breaks the town gaol, then marches on to the bridewell, leaving the freed men no order.
    for (; t < 60 * 60 && !gaolBroken(); t++) {
      if (t % 30 === 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...raiders] }, path: [entity('gaol').pos] });
      driver.runFrame(sim, DT, 1);
    }
    expect(gaolBroken()).toBe(true);
    driver.runFrame(sim, DT, 1);
    const freed = soldiers(sim, 'A').filter((d) => !raiders.has(d.id)).map((d) => d.id);
    expect(freed.length).toBeGreaterThan(0);
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [...raiders] }, path: [entity('bridewell-yard').pos] });
    // The freed march slower than the party: give them time to catch up once it stands at the bridewell.
    for (let i = 0; i < 60 * 25 && sim.getMatchResult() === null; i++) driver.runFrame(sim, DT, 1);

    const party = sim.dots.filter((d) => raiders.has(d.id) && d.hp > 0);
    const standing = sim.dots.filter((d) => freed.includes(d.id) && d.hp > 0);
    expect(standing.length).toBeGreaterThan(0);
    for (const man of standing) {
      expect(Math.min(...party.map((p) => Math.hypot(p.pos.x - man.pos.x, p.pos.y - man.pos.y)))).toBeLessThan(16);
    }
    // Given an order of their own, they keep to it and stop following.
    const to = entity('gaol-yard').pos;
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: standing.map((d) => d.id) }, path: [to] });
    for (let i = 0; i < 60 * 3 && sim.getMatchResult() === null; i++) driver.runFrame(sim, DT, 1);
    const bound = (d: { target: Vec2 | null; waypoints: Vec2[] }) => d.waypoints[d.waypoints.length - 1] ?? d.target;
    for (const man of sim.dots.filter((d) => freed.includes(d.id) && d.hp > 0)) {
      expect(Math.hypot(bound(man)!.x - to.x, bound(man)!.y - to.y)).toBeLessThan(8);
    }
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) => (e.kind === 'declareVictory' ? [e.reason ?? t.id] : [])),
    );

    for (const reason of endings) {
      const banner = hudViewModel({
        timeRemaining: 0,
        sides: [],
        localTeam: 'A',
        result: { winner: 'B', reason },
        disconnected: false,
        overtime: false,
        outcomes: ruleset.hud?.outcomes,
      }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});

describe('ravensburg: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('ravensburg', { overrun: /someone has to make it/i, goal: /open all four gaols.*everyone.*west gate/i, cartedOff: /16 cartloads.*fail/i, dawn: /before dawn/i, tooFewOut: /leave one shut.*raid/i }));
  it('never talks about controls', () => expectNoControlWords('ravensburg'));
});
