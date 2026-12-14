import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { CAR_LENGTH, trainCars } from '../render/trains';
import type { TrainScenery } from '../render/trains';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'enemy-railhead';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 4;
/** The armoured train's arrival, and the hold after it. */
const ARMOURED_AT = 90;
const HOLD = 30;
/** Seconds a company of ours walks the race from the west edge to the approach. */
const RACE_WALK = 12;
/** Seconds before its nominal time a company of ours up the line is fired. */
const DRIP_LEAD = 18;

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Enemy Railhead map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

/** The map's timetabled trains. */
function drawnTrains(): TrainScenery[] {
  return (getScenario(ID)!.map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'train' ? [s] : []));
}

function ownerOf(sim: Simulation, pointId: string): string | null {
  return sim.capturePoints.find((p) => p.id === pointId)!.owner;
}

function inRegion(p: Vec2, id: string, grow = 0): boolean {
  const r = entity(id);
  if (r.radius !== undefined) return Math.hypot(p.x - r.pos.x, p.y - r.pos.y) <= r.radius + grow;
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 + grow && Math.abs(p.y - r.pos.y) <= r.height! / 2 + grow;
}

/** The objective line's counters as the HUD shows them. */
function shownCounts(sim: Simulation): string {
  const mission = sim.getMatchStatus().objective;
  return hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, mission }).mission?.progress ?? '';
}

/**
 * Every half second each of ours goes for the nearest enemy soldier within 16, or else for
 * its plan's goal:
 * - `split`: everyone through the track throat onto the goods yard; once it has fallen, a
 *   third of the opening force holds it while the rest, and every company that comes up,
 *   take the railhead; once the armoured train is in, everyone holds the railhead.
 * - `blob`: the whole army as one body, the goods yard, then the railhead.
 * - `yard`: the whole army onto the goods yard, and it stays there.
 * - `idle`: no orders at all.
 */
type Plan = 'split' | 'blob' | 'yard' | 'idle';

interface Recording {
  result: MatchResult | null;
  seconds: number;
  /** Every dot that came on after the start: its side, id, tick and where. */
  comers: { side: string; id: number; at: number; pos: Vec2 }[];
  /** For each dot of ours that came on after the start, the tick it first stood in the approach. */
  reached: Map<number, number>;
  /** Ticks each point was first ours. */
  firstOurs: Map<string, number>;
  /** Every counter the objective line showed. */
  counts: Set<string>;
}

function play(plan: Plan, tier: AiTier, watch?: (sim: Simulation) => void): Recording {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const ours = () => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
  const opening = ours().map((d) => d.id);
  const yardGuard = new Set(opening.slice(0, Math.floor(opening.length / 3)));
  const assigned = new Set(opening);
  const known = new Set(sim.dots.map((d) => d.id));
  const rec: Recording = { result: null, seconds: 0, comers: [], reached: new Map(), firstOurs: new Map(), counts: new Set() };
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan !== 'idle' && t % 30 === 0) {
      const yardOnce = rec.firstOurs.has('goods-yard');
      const armoured = t >= ARMOURED_AT * 60;
      for (const d of ours()) {
        if (!assigned.has(d.id)) {
          assigned.add(d.id);
          const guards = ours().filter((o) => yardGuard.has(o.id)).length;
          if (armoured && guards < ours().length - guards) yardGuard.add(d.id);
        }
        const goal =
          !yardOnce ? (d.pos.x < entity('track-throat').pos.x - 10 ? 'track-throat' : 'goods-yard')
          : plan === 'yard' ? 'goods-yard'
          : plan === 'blob' ? 'railhead'
          : yardGuard.has(d.id) ? 'goods-yard'
          : 'railhead';
        let to = entity(goal).pos;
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
    for (const c of rec.comers) if (c.side === 'A' && !rec.reached.has(c.id)) {
      const d = sim.dots.find((x) => x.id === c.id);
      if (d !== undefined && inRegion(d.pos, 'approach', 4)) rec.reached.set(c.id, t);
    }
    for (const p of ['goods-yard', 'railhead']) if (ownerOf(sim, p) === 'A' && !rec.firstOurs.has(p)) rec.firstOurs.set(p, t);
    rec.counts.add(shownCounts(sim));
    watch?.(sim);
  }
  rec.result = sim.getMatchResult();
  rec.seconds = sim.getElapsed();
  return rec;
}

const played = new Map<string, Recording>();
function game(plan: Plan, tier: AiTier): Recording {
  const key = `${plan}/${tier}`;
  if (!played.has(key)) played.set(key, play(plan, tier));
  return played.get(key)!;
}

describe('Enemy Railhead mission', { timeout: 150_000 }, () => {
  it('is won by holding the goods yard and the railhead when the armoured train comes in, and both against its company', () => {
    const rec = game('split', 'easy');

    expect(rec.result).toEqual({ winner: 'A', reason: 'railheadHeld' });
    expect(rec.seconds).toBeGreaterThanOrEqual(ARMOURED_AT + HOLD - 1 / 30);
  });

  it('is lost on medium within ninety seconds when nobody moves: the armoured train comes in', () => {
    const idle = game('idle', 'medium');

    expect(idle.result).toEqual({ winner: 'B', reason: 'reinforced' });
    expect(idle.seconds).toBeLessThanOrEqual(ARMOURED_AT);
  });

  it('is lost on medium by the whole army going point to point as one body', () => {
    expect(game('blob', 'medium').result?.winner).toBe('B');
  });

  it('is lost on medium by taking the goods yard and sitting on it', () => {
    expect(game('yard', 'medium').result).toEqual({ winner: 'B', reason: 'reinforced' });
  });

  it('lets the railhead be taken from the start, without the goods yard first', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    const railhead = sim.capturePoints.find((p) => p.id === 'railhead')!;

    expect(railhead.capturableBy === 'all' || railhead.capturableBy.includes('A')).toBe(true);
    expect(sim.capturePoints.map((p) => p.id).sort()).toEqual(['goods-yard', 'railhead']);
  });

  it('brings a train in at the platform every fifteen seconds until the armoured train, never a smaller one than the last', () => {
    const { comers } = game('idle', 'medium');
    const trains = [15, 30, 45, 60, 75].map((s) => comers.filter((c) => c.side === 'B' && c.at >= s * 60 - 2 && c.at <= s * 60 + 2 && inRegion(c.pos, 'platform', 4)).length);

    expect(trains.every((n) => n > 0)).toBe(true);
    for (let i = 1; i < trains.length; i++) expect(trains[i]!).toBeGreaterThanOrEqual(trains[i - 1]!);
  });

  it('sends the barracks reserve to whichever of the goods yard and the railhead holds fewer of ours', () => {
    const rec = game('yard', 'medium');
    const yardAt = rec.firstOurs.get('goods-yard')!;
    const reserve = new Set(rec.comers.filter((c) => c.side === 'B' && c.at > yardAt + 60 && inRegion(c.pos, 'barracks', 4)).map((c) => c.id));
    let railheadFirst = 0;
    let yardFirst = 0;
    const seen = new Set<number>();
    play('yard', 'medium', (sim) => {
      for (const d of sim.dots) {
        if (!reserve.has(d.id) || seen.has(d.id)) continue;
        if (inRegion(d.pos, 'railhead-watch')) { railheadFirst++; seen.add(d.id); }
        else if (inRegion(d.pos, 'yard-watch')) { yardFirst++; seen.add(d.id); }
      }
    });

    expect(yardAt).toBeLessThan(ARMOURED_AT * 60);
    expect(reserve.size).toBeGreaterThan(0);
    expect(railheadFirst).toBeGreaterThan(yardFirst);
  });

  it('brings companies of ours up from the west along the race, and the vanguard with the armoured train', () => {
    const { comers, reached } = game('split', 'easy');
    const west = (fired: number) => comers.filter((c) => c.side === 'A' && Math.abs(c.at - fired * 60) <= 2 && c.pos.x < 0 && Math.abs(c.pos.y - entity('army-road').pos.y) <= 12);
    const landed = (fired: number) => west(fired).filter((c) => reached.has(c.id) && reached.get(c.id)! <= (fired + RACE_WALK + 4) * 60).length;

    for (const at of [30 - DRIP_LEAD, 60 - DRIP_LEAD, ARMOURED_AT]) {
      expect(west(at).length, `${at}`).toBeGreaterThan(0);
      expect(landed(at), `${at}`).toBeGreaterThan(0);
    }
  });

  it('brings the armoured train\'s company in hunting at the south platform only when it finds both points ours', () => {
    const won = game('split', 'easy');
    const idle = game('idle', 'medium');
    const company = (rec: Recording) => rec.comers.filter((c) => c.side === 'B' && Math.abs(c.at - ARMOURED_AT * 60) <= 2 && inRegion(c.pos, 'south-platform', 4)).length;

    expect(company(won)).toBeGreaterThan(0);
    expect(company(idle)).toBe(0);
  });

  it('shows the armoured train\'s clock and both points on the line from the start, then the hold clock', () => {
    const counts = [...game('split', 'easy').counts];

    expect(counts.some((c) => /armoured train 0 \/ 90/.test(c) && /0 \/ 2/.test(c))).toBe(true);
    expect(counts.some((c) => /held \d+ \/ 30/.test(c))).toBe(true);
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

  it('never draws one train over another', () => {
    // Both clocks run from the start; `armoured` stops when it runs out, so its train stands.
    const runAt = (timerId: string, seconds: number): number => {
      if (timerId === 'line') return seconds;
      if (timerId === 'armoured') return Math.min(seconds, ARMOURED_AT);
      throw new Error(`no clock for a train on '${timerId}'`);
    };
    const trains = drawnTrains();
    const clashes: string[] = [];
    for (let seconds = 0; seconds <= getScenario(ID)!.timeLimit!; seconds += 0.25) {
      const drawn = trains.map((t) => trainCars(t, Math.round(runAt(t.timerId, seconds) * 60)));
      for (let a = 0; a < drawn.length; a++) {
        for (let b = a + 1; b < drawn.length; b++) {
          if (drawn[a]!.some((p) => drawn[b]!.some((q) => Math.hypot(p.pos.x - q.pos.x, p.pos.y - q.pos.y) < CAR_LENGTH))) clashes.push(`${seconds} s`);
        }
      }
    }
    expect(trains.length).toBe(2);
    expect(clashes.length, clashes.slice(0, 3).join('; ')).toBe(0);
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


it('playtest 4 delivers enemy-railhead reinforcements inside the map holding for their first order', () => {
  const scenario = getScenario('enemy-railhead')!;
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const initial = new Set(sim.dots.filter(d => d.side === 'A').map(d => d.id));
  for (let t = 0; t < 30 * 60 + 1; t++) sim.step(1 / 60);
  const fresh = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian' && !initial.has(d.id));
  expect(fresh.length).toBeGreaterThan(0);
  const positions = fresh.map(d => ({ ...d.pos }));
  for (let tick = 0; tick < 20; tick++) sim.step(1 / 60);
  fresh.forEach((dot, i) => expect(Math.hypot(dot.pos.x - positions[i]!.x, dot.pos.y - positions[i]!.y)).toBeLessThan(4));
  const marked = sim.getReserveMarkers();
  expect(marked.some(marker => {
    const region = scenario.map.entities.find(e => e.id === marker.regionId);
    return region?.kind === 'region' && fresh.every(dot => Math.hypot(dot.pos.x - region.pos.x, dot.pos.y - region.pos.y) < 20);
  })).toBe(true);
  for (const dot of fresh) {
    expect(dot.target).toBeNull();
    expect(dot.scripted === true).toBe(false);
    expect(Math.min(dot.pos.x, scenario.map.bounds.width - dot.pos.x, dot.pos.y, scenario.map.bounds.height - dot.pos.y)).toBeGreaterThanOrEqual(60);
  }
});

describe('enemy-railhead: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('enemy-railhead', { overrun: /one soldier left standing/i, goal: /goods yard and the railhead.*hold both.*30 seconds/i, reinforced: /both must be ours when his armoured train comes in.*lose/i, dusk: /before dusk/i }));
  it('never talks about controls', () => expectNoControlWords('enemy-railhead'));
});
