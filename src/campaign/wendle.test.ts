import { describe, expect, it } from 'vitest';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

import { AiController } from '../ai/controller';
import { createDot } from '../core/dot';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { FrontObserver } from './fronts.testkit';
import { PaceObserver } from './pace.testkit';

const ID = 'wendle';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 3;
const NAMES = ['east', 'middle', 'west'];

function entity(id: string): { pos: Vec2; width: number; height: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Wendle map has no entity '${id}'`);
  return found as unknown as { pos: Vec2; width: number; height: number };
}
const BRIDGES = getScenario(ID)!.map.presentation!.scenery.filter((s) => s.kind === 'bridge').map((s) => s.pos);
const MARKS = [1, 2, 3].map((n) => entity(`bridge-${n}-west`).pos);
const TOWN: Vec2 = { x: 40, y: 130 };
const blown = (sim: Simulation, n: number): boolean => sim.obstacles.some((o) => o.id === `bridge-${n}-rubble`);
const stragglers = (sim: Simulation) => sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian' && !d.entityId?.startsWith('sapper'));
/** Which stretch of the delta (east of bridge n, west of the one before) a point is in. */
const stretchOf = (x: number): number => (x > BRIDGES[0]!.x ? 1 : x > BRIDGES[1]!.x ? 2 : 3);

/**
 * A delayed first-timer (1.5–4 s reactions, ±4 aim) playing one of the named plans on what the screen shows:
 * - `early`: hold west of each bridge; blow it once its five stragglers are in and at most one is still east;
 * - `bridgehead`: hold east of each bridge until every straggler is over, then cross and blow it;
 * - `rush`: fall back west and blow each bridge at once;
 * - `hold`: hold east of the first bridge and never fall back.
 */
type Plan = 'early' | 'bridgehead' | 'rush' | 'hold';

function play(plan: Plan, tier: AiTier, watch?: (sim: Simulation) => void, before?: (sim: Simulation) => void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }));
  before?.(sim);
  const companies = ['north-company', 'south-company'].map((name) => sim.dots.filter((d) => d.entityId?.startsWith(name)).map((d) => d.id));
  const sappers = sim.dots.filter((d) => d.entityId?.startsWith('sapper')).map((d) => d.id);
  let seed = 1973;
  const random = (): number => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32);
  const pending: { due: number; ids: number[]; target: Vec2 }[] = [];
  const issued = new Set<string>();
  const known = new Set<number>(sappers);
  const stretch = new Map<number, number>();
  let tick = 0;
  const order = (key: string, ids: number[], to: Vec2): void => {
    if (issued.has(key)) return;
    issued.add(key);
    pending.push({ due: tick + Math.ceil((1.5 + random() * 2.5) * 60), ids: [...ids], target: { x: to.x + (random() * 2 - 1) * 4, y: to.y + (random() * 2 - 1) * 4 } });
  };
  const west = (n: number, side: number): Vec2 => ({ x: BRIDGES[n - 1]!.x - 22, y: BRIDGES[n - 1]!.y + (side === 0 ? -10 : 14) });
  const east = (n: number, side: number): Vec2 => ({ x: BRIDGES[n - 1]!.x + 22, y: BRIDGES[n - 1]!.y + (side === 0 ? -12 : 12) });
  let stage = 1;
  for (; tick < MAX_TICKS && sim.getMatchResult() === null; tick++) {
    const status = sim.getMatchStatus().objective;
    const down = /The (east|middle|west) bridge is down/.exec(status?.text ?? '');
    if (down) stage = NAMES.indexOf(down[1]!) + 2;
    for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian' && !known.has(d.id)) { known.add(d.id); stretch.set(d.id, stretchOf(d.pos.x)); }
    for (const d of sim.dots) {
      if (d.side !== 'A' || d.role === 'civilian' || companies.some((c) => c.includes(d.id))) continue;
      const side = companies[0]!.length <= companies[1]!.length ? 0 : 1;
      companies[side]!.push(d.id);
      order(`fresh-${d.id}`, [d.id], stage > 3 ? TOWN : west(stage, side));
    }
    if (stage > 3) order('town', [...companies.flat(), ...sappers], TOWN);
    else {
      const k = `stage-${stage}`;
      const holdEast = plan === 'bridgehead' || plan === 'hold';
      companies.forEach((c, i) => order(`${k}-hold-${i}`, c, holdEast ? east(stage, i) : west(stage, i)));
      order(`${k}-sappers`, sappers, { x: BRIDGES[stage - 1]!.x - 34, y: BRIDGES[stage - 1]!.y + 6 });
      const seen = [...stretch.values()].filter((s) => s === stage).length;
      const stillEast = status?.also?.find((c) => c.label === 'still east')?.done ?? 0;
      const ready = plan === 'rush' ? tick > 6 * 60 : plan === 'early' ? seen >= 5 && stillEast <= 1 : plan === 'bridgehead' ? seen >= 5 && stillEast === 0 : false;
      if (ready) {
        if (plan === 'bridgehead') companies.forEach((c, i) => order(`${k}-cross-${i}`, c, west(stage, i)));
        order(`${k}-blow`, sappers, MARKS[stage - 1]!);
      }
    }
    for (let i = 0; i < pending.length;) {
      const next = pending[i]!;
      if (next.due > tick) { i++; continue; }
      pending.splice(i, 1);
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: next.ids }, path: [next.target] });
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

const cache = new Map<string, { result: MatchResult | null; lost: number }>();
function outcome(plan: Plan, tier: AiTier): { result: MatchResult | null; lost: number } {
  const key = `${plan}-${tier}`;
  if (!cache.has(key)) {
    let lost = 0;
    const result = play(plan, tier, (sim) => { lost = sim.getLostCount('A', 'civilian'); });
    cache.set(key, { result, lost });
  }
  return cache.get(key)!;
}

describe('Wendle Bridges: blow now or wait for the stragglers', { timeout: 120_000 }, () => {
  it('wins by blowing each bridge with its wounded straggler still out, at the cost of three of the four losses allowed', () => {
    for (const tier of ['easy', 'medium'] as const) {
      expect(outcome('early', tier), tier).toEqual({ result: { winner: 'A', reason: 'safe' }, lost: 3 });
    }
  });

  it('wins by holding east of each bridge until every straggler is over, fighting the pursuit that piles up', () => {
    expect(outcome('bridgehead', 'easy').lost).toBeLessThan(3);
    for (const tier of ['easy', 'medium'] as const) {
      expect(outcome('bridgehead', tier).result, tier).toEqual({ winner: 'A', reason: 'safe' });
    }
  });

  it('is lost by blowing every bridge at once and leaving the stragglers to the pursuit', () => {
    expect(outcome('rush', 'medium').result).toEqual({ winner: 'B', reason: 'stragglersLost' });
  });

  it('is lost on medium by holding east of the first bridge: the pursuit that piles up goes for the sappers', () => {
    expect(outcome('hold', 'medium').result).toEqual({ winner: 'B', reason: 'stragglersLost' });
  });

  it('brings each column of stragglers in at a marked entry with no foe within sixty of any of them as they come in', () => {
    const entries = new Set<number>();
    const near: string[] = [];
    const seen = new Set<number>();
    play('bridgehead', 'medium', (sim) => {
      for (const d of stragglers(sim)) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const s = stretchOf(d.pos.x);
        if (!entries.has(s)) {
          entries.add(s);
          if (!sim.regions.find((r) => r.id === `${s < 3 ? 'north' : 'south'}-tail-${s}`)?.marked) near.push(`stretch ${s}: entry not marked`);
        }
        const foe = sim.dots.find((f) => f.side === 'B' && f.hp > 0 && Math.hypot(f.pos.x - d.pos.x, f.pos.y - d.pos.y) < 60);
        if (foe) near.push(`straggler ${d.id} came in at ${d.pos.x.toFixed(0)},${d.pos.y.toFixed(0)} with a foe at ${foe.pos.x.toFixed(0)},${foe.pos.y.toFixed(0)}`);
      }
    });

    expect([...entries].sort()).toEqual([1, 2, 3]);
    expect(near.slice(0, 3)).toEqual([]);
  });

  it('sends each stage\'s pursuit in ten seconds after its column starts in', () => {
    const firstOurs = new Map<number, number>();
    const firstHunter = new Map<number, number>();
    const seen = new Set<number>();
    let tick = 0;
    play('bridgehead', 'medium', (sim) => {
      tick++;
      for (const d of sim.dots) {
        if (seen.has(d.id) || d.entityId !== undefined) continue;
        seen.add(d.id);
        const s = stretchOf(d.pos.x);
        if (d.side === 'A' && d.role === 'civilian' && !firstOurs.has(s)) firstOurs.set(s, tick);
        // The opening vanguard (in by three seconds) digs in on the far side of the road; the pursuit comes after.
        if (d.side === 'B' && tick > 3 * 60 && !firstHunter.has(s)) firstHunter.set(s, tick);
      }
    });

    for (const s of [1, 2, 3]) expect(firstHunter.get(s)! - firstOurs.get(s)!, `stretch ${s}`).toBeGreaterThanOrEqual(9.5 * 60);
  });

  it('fires a bridge the moment a sapper stands on its mark with none of our fighters east, stragglers or not, and with no clock', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    sim.step(DT);
    for (const d of sim.dots.filter((x) => x.side === 'A' && x.role !== 'civilian')) d.pos = { ...TOWN };
    for (const d of sim.dots.filter((x) => x.entityId?.startsWith('sapper'))) d.pos = { x: TOWN.x, y: TOWN.y + 10 };
    for (let t = 0; t < 4 * 60; t++) sim.step(DT);
    const before = blown(sim, 1);
    sim.dots.find((d) => d.entityId === 'sapper-1')!.pos = { ...MARKS[0]! };
    sim.step(DT);

    expect(before).toBe(false);
    expect(blown(sim, 1)).toBe(true);
    expect(stragglers(sim).filter((d) => d.pos.x > BRIDGES[0]!.x).length).toBeGreaterThan(0);
    expect(getScenario(ID)!.ruleset.timers.every((t) => !/withdraw|gather/.test(t.id))).toBe(true);
  });

  it('never fires a bridge while a fighter or a sapper of ours is still east of it', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    sim.step(DT);
    const fighters = sim.dots.filter((x) => x.side === 'A' && x.role !== 'civilian');
    for (const d of fighters.slice(1)) d.pos = { ...TOWN };
    for (const d of sim.dots.filter((x) => x.entityId?.startsWith('sapper'))) d.pos = { x: TOWN.x, y: TOWN.y + 10 };
    const sapper = sim.dots.find((d) => d.entityId === 'sapper-1')!;
    for (let t = 0; t < 3 * 60; t++) { sapper.pos = { ...MARKS[0]! }; sim.step(DT); }
    const withFighterEast = blown(sim, 1);
    fighters[0]!.pos = { ...TOWN };
    sim.dots.find((d) => d.entityId === 'sapper-2')!.pos = { x: BRIDGES[0]!.x + 30, y: BRIDGES[0]!.y };
    for (let t = 0; t < 60; t++) { sapper.pos = { ...MARKS[0]! }; sim.step(DT); }
    const withSapperEast = blown(sim, 1);

    expect(withFighterEast).toBe(false);
    expect(withSapperEast).toBe(false);
  });

  it('keeps every charge off the road: the army and its sappers marching west over the bridges never fire one by passing', () => {
    const def = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }));
    driver.runFrame(sim, DT, 1);
    const ours = sim.dots.filter((d) => d.side === 'A').map((d) => d.id);
    for (const d of sim.dots.filter((x) => x.side === 'A')) d.pos = { x: BRIDGES[0]!.x + 14, y: BRIDGES[0]!.y };
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: ours }, path: [{ x: BRIDGES[0]!.x - 60, y: BRIDGES[0]!.y + 4 }] });
    let fired = false;
    for (let t = 0; t < 12 * 60; t++) { driver.runFrame(sim, DT, 1); fired ||= blown(sim, 1); }

    expect(fired).toBe(false);
    for (const [i, mark] of MARKS.entries()) expect(Math.abs(mark.y - BRIDGES[i]!.y), `bridge ${i + 1}`).toBeGreaterThan(entity(`bridge-${i + 1}-west`).height / 2 + 8);
  });

  it('hunts down a straggler left east of a blown bridge, so leaving one costs one of the four losses', () => {
    let lostWhenBlown: number | null = null;
    let lostBeforeNext: number | null = null;
    play('early', 'medium', (sim) => {
      if (lostWhenBlown === null && blown(sim, 1)) lostWhenBlown = sim.getLostCount('A', 'civilian');
      if (lostBeforeNext === null && blown(sim, 2)) lostBeforeNext = sim.getLostCount('A', 'civilian');
    });

    expect(lostBeforeNext! - lostWhenBlown!).toBeGreaterThanOrEqual(1);
  });

  it('sends more of the pursuit for as long as a bridge stands, and only the stage\'s first parties once it is down', () => {
    const foesBy = (plan: Plan): number => {
      const ids = new Set<number>();
      let tick = 0;
      play(plan, 'medium', (sim) => { tick++; if (tick < 55 * 60) for (const d of sim.dots) if (d.side === 'B' && stretchOf(d.pos.x) === 1 && d.pos.x > 400) ids.add(d.id); });
      return ids.size;
    };
    expect(foesBy('hold')).toBeGreaterThan(foesBy('early') + 10);
  });

  it('counts on the line how many of ours are still east of the bridge to blow', () => {
    const mismatches: string[] = [];
    let checked = 0;
    play('bridgehead', 'medium', (sim) => {
      const objective = sim.getMatchStatus().objective;
      const call = /approaching the (east|middle|west) bridge/.exec(objective?.text ?? '');
      if (call === null) return;
      const n = NAMES.indexOf(call[1]!) + 1;
      const r = entity(`beyond-${n}`);
      const east = sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian' && Math.abs(d.pos.x - r.pos.x) <= r.width / 2 && Math.abs(d.pos.y - r.pos.y) <= r.height / 2).length;
      const shown = (objective!.also ?? []).find((c) => c.label === 'still east');
      checked++;
      if (shown?.done !== east) mismatches.push(`bridge ${n}: shown ${shown?.done}, ${east} there`);
    });

    expect(checked).toBeGreaterThan(0);
    expect(mismatches.slice(0, 3)).toEqual([]);
  });

  it('shows on every line the fallen against the limit, the rearguard in Wendle, and, while a bridge stands, who is still east of it', () => {
    const shown = new Set<string>();
    play('early', 'easy', (sim) => {
      const objective = sim.getMatchStatus().objective;
      if (objective === undefined) return;
      const counters = [...(objective.progress === null ? [] : [objective.progress]), ...(objective.also ?? [])];
      shown.add(counters.map((c) => (c.target === undefined ? `${c.label} n` : `${c.label} n / ${c.target}`)).join(' · '));
    });

    expect([...shown].sort()).toEqual(['lost n / 4 · in Wendle n', 'lost n / 4 · in Wendle n · still east n']);
  });

  it('blows the bridges in order: none before the one east of it is down', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    sim.step(DT);
    const sapper = sim.dots.find((d) => d.entityId?.startsWith('sapper'))!;
    for (let t = 1; t < 20 * 60 && sim.getMatchResult() === null; t++) {
      for (const d of sim.dots) {
        if (d.side === 'B') d.hp = -1000;
        else if (d.role !== 'civilian' || d.entityId?.startsWith('sapper')) d.pos = { ...(d.id === sapper.id ? MARKS[2]! : TOWN) };
      }
      sim.step(DT);
    }
    expect([1, 2, 3].map((n) => blown(sim, n))).toEqual([false, false, false]);
  });

  it('marks Wendle and calls everyone into it once the west bridge is down', () => {
    let after: { text: string; town: boolean } | null = null;
    let before: boolean | null = null;
    play('bridgehead', 'medium', (sim) => {
      const town = sim.regions.find((r) => r.id === 'town')?.marked === true;
      if (!blown(sim, 3)) { before = town; return; }
      after ??= { text: sim.getMatchStatus().objective?.text ?? '', town };
    });

    expect(before).toBe(false);
    expect(after).toEqual({ text: expect.stringMatching(/everyone\b.*into .*Wendle/i), town: true });
  });

  it('holds the win back while a straggler is still out in the delta', () => {
    let added = false;
    const result = play('bridgehead', 'easy', (sim) => {
      const out = sim.dots.find((d) => d.id === 99_999);
      if (out !== undefined) { out.hp = 1e9; out.pos = { x: 160, y: 20 }; out.vel = { x: 0, y: 0 }; }
      if (added || !blown(sim, 2)) return;
      sim.addDot(createDot({ id: 99_999, side: 'A', role: 'civilian', pos: { x: 160, y: 20 } }));
      added = true;
    });

    expect(added).toBe(true);
    expect(result?.reason).not.toBe('safe');
  });

  it('counts the sappers among the fallen: two sappers and two stragglers cut down lose it', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    sim.step(DT);
    for (const d of sim.dots.filter((x) => x.side === 'A' && x.entityId?.startsWith('sapper')).slice(0, 2)) d.hp = -1000;
    const killed = new Set<number>();
    for (let t = 1; t < 60 * 60 && sim.getMatchResult() === null; t++) {
      sim.step(DT);
      for (const d of stragglers(sim)) {
        if (killed.size < 2) killed.add(d.id);
        if (killed.has(d.id)) d.hp = -1000;
      }
    }

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'stragglersLost' });
  });

  it('keeps three sapper deaths below the displayed four-loss limit while a fourth remains', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    sim.step(DT);
    for (const d of sim.dots.filter((d) => d.entityId?.startsWith('sapper')).slice(0, 3)) d.hp = -1000;
    for (let tick = 0; tick < 60; tick++) sim.step(DT);
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getMatchStatus().objective?.progress).toMatchObject({ done: 3, target: 4 });
  });

  it('is overrun only once every fighter is down, and the banner says the sappers and stragglers cannot hold the delta alone', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'easy'));
    sim.step(DT);
    const fighters = sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian');
    for (const d of fighters.slice(1)) d.hp = -1000;
    for (let t = 0; t < 60; t++) sim.step(DT);
    const withOneLeft = sim.getMatchResult();
    fighters[0]!.hp = -1000;
    for (let t = 0; t < 60 && sim.getMatchResult() === null; t++) sim.step(DT);

    expect(withOneLeft).toBeNull();
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'overrun' });
    expect(getScenario(ID)!.ruleset.hud?.outcomes?.overrun).toMatch(/fighter/i);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'declareVictory' ? [e.reason ?? t.id] : [])));
    for (const reason of endings) {
      const banner = hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: { winner: 'B', reason }, disconnected: false, overtime: false, outcomes: ruleset.hud?.outcomes }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});

describe('Wendle pressure', { timeout: 120_000 }, () => {
  it('keeps the rearguard fighting through a waiting withdrawal', () => {
    let observer: PaceObserver;
    const result = play('bridgehead', 'medium', () => observer.sample(), (sim) => { observer = new PaceObserver(sim, { world: getScenario(ID)!.map.bounds }); });
    const metrics = observer!.finish();
    expect.soft(result?.winner).toBe('A');
    // Measured 0.18–0.25 over five players (design/fun-audit/redesign/wendle.md); waiting is a fight, blowing early is not.
    expect(metrics.combatFraction).toBeGreaterThanOrEqual(0.15);
  });

  it('shows the enemy within fifteen seconds and loses an idle rearguard by sixty', () => {
    const scenario = getScenario(ID)!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }), new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    const observer = new PaceObserver(sim, { world: scenario.map.bounds });
    for (let tick = 0; tick < 60 * 60 && sim.getMatchResult() === null; tick++) { driver.runFrame(sim, DT, 1); observer.sample(); }
    const metrics = observer.finish();
    expect(metrics.firstVisibleEnemySeconds).not.toBeNull();
    expect(metrics.firstVisibleEnemySeconds!).toBeLessThanOrEqual(15);
    expect(sim.getMatchResult()?.winner).toBe('B');
  });

  it('never has more than two of our parties under attack at once on medium', () => {
    let fronts: FrontObserver | undefined;
    play('bridgehead', 'medium', (sim) => { fronts ??= new FrontObserver(sim); fronts.sample(); });
    expect(fronts!.maxLive).toBeLessThanOrEqual(2);
  });

  it('sends each column of stragglers in on one side of the road, the last on the side away from the ford', () => {
    const sides = new Map<number, Set<string>>();
    const seen = new Set<number>();
    play('early', 'medium', (sim) => {
      for (const d of stragglers(sim)) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        const s = stretchOf(d.pos.x);
        sides.set(s, (sides.get(s) ?? new Set()).add(d.pos.y < 130 ? 'north' : 'south'));
      }
    });
    expect([1, 2, 3].map((s) => [...(sides.get(s) ?? [])])).toEqual([['north'], ['north'], ['south']]);
  });
});

describe('wendle: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('wendle', { overrun: /every fighter falls/i,
    goal: /sappers.*blow all three bridges/i,
    stragglersLost: /lose four.*sappers and stragglers.*fail/i,
    caught: /everyone.*wendle.*before.*army arrives/i,
  }));
  it('never talks about controls', () => expectNoControlWords('wendle'));
});
