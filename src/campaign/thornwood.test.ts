import { describe, expect, it } from 'vitest';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { PaceObserver } from './pace.testkit';
import { FrontObserver } from './fronts.testkit';

const ID = 'thornwood';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 4;
const RIDES = [
  { mouth: 'hollin-mouth', head: 'hollin-head' },
  { mouth: 'charcoal-mouth', head: 'charcoal-head' },
  { mouth: 'wolfpit-mouth', head: 'wolfpit-head' },
] as const;

/** Distance from `p` to the segment `a`–`b`. */
function toSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Thornwood map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

function near(p: Vec2, q: Vec2, within: number): boolean {
  return Math.hypot(p.x - q.x, p.y - q.y) <= within;
}

function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  if (r.radius !== undefined) return near(p, r.pos, r.radius);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

/** The west fields, where the train's road ends. */
const WEST_FIELDS: Vec2 = { x: 40, y: 120 };

type Plan = 'leapfrog' | 'pickets' | 'abandon';

function nearest(from: Vec2, candidates: readonly Vec2[]): Vec2 | null {
  let found: Vec2 | null = null;
  let best = Infinity;
  for (const p of candidates) {
    const dist = Math.hypot(p.x - from.x, p.y - from.y);
    if (dist < best) {
      best = dist;
      found = p;
    }
  }
  return found;
}

/**
 * Play Thornwood headlessly against the AI. Every half second the company that starts at
 * the wood edge walks with the train — each goes for an enemy within 20 of the train,
 * else to the train — and everyone else (the screen) goes for any enemy within 30 of
 * itself, else:
 * - `leapfrog`: to the mouth of the ride the objective line names (the nearer one when it
 *   names two); with none named, to the next ride mouth ahead of the train, or the train
 *   once it is past them all.
 * - `pickets`: holds its post.
 * `abandon` sends the whole rearguard for the west fields at once.
 */
function play(plan: Plan, tier: AiTier = 'easy', watch?: (sim: Simulation) => void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const train = sim.payloads.find((p) => p.id === 'baggage')!;
  const company = new Set(sim.dots.filter((d) => d.entityId?.startsWith('wood-edge')).map((d) => d.id));
  // West along the road: Hollin, then Charcoal, then Wolfpit.
  const mouths = RIDES.map((r) => ({ pos: entity(r.mouth).pos, head: entity(r.head).pos }));
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (plan === 'abandon' && t === 0) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [WEST_FIELDS] });
    if (plan !== 'abandon' && t % 30 === 0) {
      const enemies = sim.dots.filter((d) => d.side === 'B');
      for (const f of sim.dots.filter((d) => d.side === 'A')) {
        const withTrain = company.has(f.id) || f.entityId === undefined;
        const around = withTrain ? train.pos : f.pos;
        let target = nearest(f.pos, enemies.filter((e) => near(e.pos, around, withTrain ? 20 : 30)).map((e) => e.pos));
        if (target === null && withTrain) target = train.pos;
        if (target === null && plan === 'leapfrog') {
          // The forester's tower sees a party on its way down a ride.
          const named = mouths.filter((m) => enemies.some((e) => toSegment(e.pos, m.head, m.pos) < 8)).map((m) => m.pos);
          const ahead = mouths.find((m) => m.pos.x < train.pos.x - 4)?.pos;
          target = nearest(f.pos, named) ?? ahead ?? train.pos;
        }
        if (target !== null) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [f.id] }, path: [target] });
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

/** Enemy dots standing in Wolfpit ride's mouth when the train comes into range for a column strike. */
function blockWhenTheTrainComesUp(tier: AiTier): number | null {
  const block = entity('road-block').pos;
  let standing: number | null = null;
  follow('company', tier, (sim) => {
    const train = sim.payloads[0]!;
    if (standing !== null || !near(train.pos, block, COLUMN_STRIKE_RANGE)) return;
    standing = sim.dots.filter((d) => d.side === 'B' && inRegion(d.pos, 'wolfpit-mouth')).length;
  });
  return standing;
}

interface Recording {
  /** Every change of the objective line, with the tick it showed. */
  changes: { tick: number; text: string }[];
  /** Tick a dot of the party that came down each ride first reached the ride's mouth. */
  reachedMouth: Map<string, number>;
  /** Ticks the train moved without more of ours than theirs on it. */
  movedAgainstTheRule: number;
}

let escorted: Recording | undefined;
function leapfrogOnEasy(): Recording {
  if (escorted !== undefined) return escorted;
  const rec: Recording = { changes: [], reachedMouth: new Map(), movedAgainstTheRule: 0 };
  let tick = 0;
  let last = -1;
  /** Each enemy dot first seen at a ride's head, by the ride's mouth. */
  const partyOf = new Map<number, string>();
  const heads = RIDES.map((r) => ({ mouth: r.mouth, head: r.head }));
  play('leapfrog', 'easy', (sim) => {
    tick++;
    const text = sim.getMatchStatus().objective?.text;
    if (text !== undefined && rec.changes.at(-1)?.text !== text) {
      rec.changes.push({ tick, text });
    }
    for (const d of sim.dots) {
      if (d.side !== 'B') continue;
      if (!partyOf.has(d.id)) {
        const at = heads.find((h) => near(d.pos, entity(h.head).pos, 12));
        if (at !== undefined) partyOf.set(d.id, at.mouth);
      }
      const mouth = partyOf.get(d.id);
      if (mouth !== undefined && !rec.reachedMouth.has(mouth) && inRegion(d.pos, mouth)) rec.reachedMouth.set(mouth, tick);
    }
    const train = sim.payloads[0]!;
    // Read after the step that moved the train, so allow half a unit at the rim for that step's movement.
    const on = (side: string, slack: number) =>
      sim.dots.filter((d) => d.side === side && near(d.pos, train.pos, train.radius + slack)).length;
    if (last >= 0 && train.progress > last && on('A', 0.5) <= on('B', -0.5)) rec.movedAgainstTheRule++;
    last = train.progress;
  });
  escorted = rec;
  return rec;
}


/** The road block once it has dug in: the enemy dots in the region round Wolfpit's mouth. */
function blockCentre(sim: Simulation): Vec2 {
  const block = sim.dots.filter((d) => d.side === 'B' && inRegion(d.pos, 'road-block'));
  if (block.length === 0) return entity('road-block').pos;
  return { x: block.reduce((n, d) => n + d.pos.x, 0) / block.length, y: block.reduce((n, d) => n + d.pos.y, 0) / block.length };
}

/**
 * How a first-time player follows the objective line, each order given once, two seconds
 * after its line shows:
 * - `lesson` (the pincer): the company by the train onto the wagon; when the block is named, the
 *   crossroads guard to the ground in front of it and the pickets in the west fields to the ground
 *   behind it, then both onto it six seconds later; both back onto the wagon once the road is clear.
 * - `column`: everyone but the west-field pickets onto the wagon, every reserve party too as it
 *   musters; the pickets behind the block when it is named; the column and the pickets onto the
 *   block together once the wagon comes within 60 of it; everyone back onto the wagon once clear.
 * - `company`: only the company onto the wagon; the block goes unheeded.
 * - `head-on`: the company onto the wagon, and when the block is named the crossroads guard
 *   straight at it on its own.
 */
type Follow = 'lesson' | 'column' | 'company' | 'head-on' | 'blob';
const COLUMN_STRIKE_RANGE = 60;
const IN_FRONT: Vec2 = { x: 160, y: 117 };
const BEHIND: Vec2 = { x: 120, y: 119 };

function follow(plan: Follow, tier: AiTier, watch?: (sim: Simulation) => void): MatchResult | null {
  const REACT = 2 * 60;
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const train = sim.payloads.find((p) => p.id === 'baggage')!;
  const party = (prefix: string): number[] =>
    sim.dots.filter((d) => d.side === 'A' && d.entityId?.startsWith(prefix)).map((d) => d.id);
  const order = (ids: number[], to: Vec2): void => driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids }, path: [to] });
  let line = '';
  let shownAt = 0;
  let closeAt = -1;
  let strikeAt: number | null = null;
  const joined = new Set<number>();
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    const text = sim.getMatchStatus().objective?.text ?? '';
    if (text !== line) { line = text; shownAt = t; }
    if (plan === 'blob') {
      // One crowd: WHOLE ARMY onto the wagon at the start and again at every new line.
      if (t === shownAt + REACT) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [{ ...train.pos }] });
      driver.runFrame(sim, DT, 1);
      watch?.(sim);
      continue;
    }
    if (plan === 'column') {
      if (t === REACT) order(sim.dots.filter((d) => d.side === 'A' && !d.entityId?.startsWith('wolfpit')).map((d) => d.id), { ...train.pos });
      const fresh = sim.dots.filter((d) => d.side === 'A' && d.entityId === undefined && !joined.has(d.id));
      if (fresh.length > 0) { fresh.forEach((d) => joined.add(d.id)); order(fresh.map((d) => d.id), { ...train.pos }); }
      if (t === shownAt + REACT && /roadblock/i.test(line)) order(party('wolfpit'), BEHIND);
      if (strikeAt === null && line !== '' && sim.getElapsed() > 5 && near(train.pos, entity('road-block').pos, COLUMN_STRIKE_RANGE)) {
        strikeAt = t;
        const block = blockCentre(sim);
        order(sim.dots.filter((d) => d.side === 'A' && !d.entityId?.startsWith('wolfpit') && near(d.pos, train.pos, 30)).map((d) => d.id), block);
        order(party('wolfpit'), block);
      }
      if (t === shownAt + REACT && /road is clear/.test(line)) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [{ ...train.pos }] });
      driver.runFrame(sim, DT, 1);
      watch?.(sim);
      continue;
    }
    if (t === REACT) order(party('wood-edge'), { ...train.pos });
    if (plan !== 'company' && t === shownAt + REACT) {
      if (/roadblock/i.test(line)) {
        if (plan === 'head-on') order(party('crossroads'), blockCentre(sim));
        else { order(party('crossroads'), IN_FRONT); order(party('wolfpit'), BEHIND); closeAt = t + 6 * 60; }
      }
      if (plan === 'lesson' && /road is clear/.test(line)) order([...party('crossroads'), ...party('wolfpit')], { ...train.pos });
      if (plan === 'lesson' && /raiders|pursuit/.test(line)) {
        order(sim.dots.filter((d) => d.side === 'A' && ((!d.entityId && !d.scripted) || d.entityId?.startsWith('tower-watch'))).map((d) => d.id), train.pos);
      }
      if (plan === 'lesson' && /Hesk's reserves/.test(line)) {
        const reserves = sim.dots.filter((d) => d.side === 'A' && !d.entityId && !d.scripted && near(d.pos, entity('our-reserves').pos, 20)).map((d) => d.id);
        const threat = sim.dots.filter((d) => d.side === 'B').sort((a, b) =>
          Math.hypot(a.pos.x - train.pos.x, a.pos.y - train.pos.y) - Math.hypot(b.pos.x - train.pos.x, b.pos.y - train.pos.y))[0];
        order(reserves, /reserves are here.*west fields/.test(line) ? train.pos : threat?.pos ?? train.pos);
      }
    }
    if (t === closeAt && !/road is clear/.test(line)) {
      const block = blockCentre(sim);
      order(party('crossroads'), block);
      order(party('wolfpit'), block);
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

interface Lesson {
  result: MatchResult | null;
  /** Every change of the objective line, with the tick it showed and the markers drawn then. */
  lines: { tick: number; text: string; marked: string[] }[];
}

const lessons = new Map<AiTier, Lesson>();
function lessonOn(tier: AiTier): Lesson {
  const cached = lessons.get(tier);
  if (cached !== undefined) return cached;
  const rec: Lesson = { result: null, lines: [] };
  let tick = 0;
  rec.result = follow('lesson', tier, (sim) => {
    tick++;
    const text = sim.getMatchStatus().objective?.text ?? '';
    if (rec.lines.at(-1)?.text !== text) {
      const marked = sim.regions.filter((r) => r.id.startsWith('mark-') && r.marked === true).map((r) => r.id);
      rec.lines.push({ tick, text, marked });
    }
  });
  lessons.set(tier, rec);
  return rec;
}

/** The objective line's counters as the HUD shows them, or `null` when it shows none. */
function progressLine(sim: Simulation): string | null {
  const objective = sim.getMatchStatus().objective;
  return hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, mission: objective }).mission?.progress ?? null;
}

describe('Thornwood mission', { timeout: 120_000 }, () => {
  it('is won on medium by leapfrogging the pickets ahead to clear the road, the moment the train reaches the marked west fields short of the last of its track', () => {
    let share = 0;
    const result = play('leapfrog', 'medium', (sim) => {
      share = sim.payloads[0]!.progress / sim.payloads[0]!.progressTicks;
    });

    expect(result).toEqual({ winner: 'A', reason: 'throughTheWood' });
    expect(share).toBeLessThan(1);
  });

  it.each(['easy', 'medium'] as const)('is won on %s by a first-timer who follows the line\u2019s steps and orders each party once', (tier) => {
    expect(lessonOn(tier).result).toEqual({ winner: 'A', reason: 'throughTheWood' });
  });

  it('walks the train out with a company ordered onto the wagon once: they keep pace with it', () => {
    // Only the company is ever ordered, once: the train still rolls on past the crossroads with it.
    let share = 0;
    follow('company', 'medium', (sim) => { share = Math.max(share, sim.payloads[0]!.progress / sim.payloads[0]!.progressTicks); });
    expect(share).toBeGreaterThan(0.5);
  });

  it('is lost on medium when only the company walks the train and the block is left standing', () => {
    expect(follow('company', 'medium')?.winner).toBe('B');
  });

  it('is lost on medium when one party goes at the block head-on instead of from two sides', () => {
    expect(follow('head-on', 'medium')?.winner).toBe('B');
  });

  it('announces the roadblock and its deadline without adding step markers', () => {
    const { lines } = lessonOn('medium');
    const block = lines.filter((l) => /roadblock/i.test(l.text));
    expect(block).toHaveLength(1);
    expect(lines.every((l) => l.marked.length === 0)).toBe(true);
    expect(getScenario(ID)!.map.entities.filter((e) => e.id.startsWith('mark-'))).toEqual([]);
    const said = getScenario(ID)!.ruleset.triggers.find((t) => t.id === 'a-block')!.effects.flatMap((e) => (e.kind === 'say' ? e.lines.map((l) => l.text) : []));
    expect(said.join(' ')).toMatch(/dug in/);
    expect(said.join(' ')).toMatch(/75 seconds/);
  });

  it('is won on easy and medium by marching the whole column onto the block with the pickets behind it', () => {
    expect(follow('column', 'easy')).toEqual({ winner: 'A', reason: 'throughTheWood' });
    expect(follow('column', 'medium')).toEqual({ winner: 'A', reason: 'throughTheWood' });
  });

  it('leaves the west fields empty of the enemy: no one is dug in at the destination', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    for (let tick = 0; tick < 40 * 60; tick++) {
      sim.step(DT);
      expect(sim.dots.filter((d) => d.side === 'B' && near(d.pos, WEST_FIELDS, 24))).toEqual([]);
    }
  });

  it('shows the rearguard\'s losses against its whole strength from the first line, and loses when all are down', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    sim.step(DT);
    const counter = (sim.getMatchStatus().objective?.also ?? []).find((c) => c?.label === 'rearguard lost');
    const authored = getScenario(ID)!.map.entities.filter((e) => e.kind === 'unit' && e.side === 'A').length;
    expect(counter?.target).toBe(authored + 16);
    expect(getScenario(ID)!.ruleset.triggers.find((t) => t.id === 'c-overrun')!.conditions).toContainEqual(
      expect.objectContaining({ kind: 'or', children: expect.arrayContaining([expect.objectContaining({ kind: 'lostAtLeast', atLeast: authored + 16 })]) }));
  });

  it('draws the end of the road for the player and shows no capture point', () => {
    const { map } = getScenario(ID)!;
    const fields = map.entities.find((e) => e.id === 'west-fields');
    const train = map.entities.find((e) => e.kind === 'payload');

    expect(fields).toMatchObject({ kind: 'region', marked: true });
    expect(train?.kind === 'payload' && Math.hypot(train.path.at(-1)!.x - fields!.pos.x, train.path.at(-1)!.y - fields!.pos.y)).toBe(0);
    expect(map.entities.filter((e) => e.kind === 'capturePoint')).toEqual([]);
  });

  it('counts the time left on every objective line from the first while an abandoned train fails', () => {
    const lines = new Set<string>();
    const result = play('abandon', 'easy', (sim) => {
      const p = progressLine(sim);
      if (p !== null) lines.add(p.replace(/\d+/g, 'n'));
    });

    expect(result?.winner).toBe('B');
    // The road clock joins the time while the surround lesson runs.
    expect([...lines].sort()).toEqual(['time n / n · clear the road n / n · rearguard lost n / n', 'time n / n · rearguard lost n / n']);
  });

  it('keeps the road block standing while it is not cleared: with only pickets standing, it is still there when the train comes up', () => {
    expect(blockWhenTheTrainComesUp('medium')).toBeGreaterThan(0);
  });

  it('stops the train after the rearguard passes it and leaves', () => {
    let afterDeparture: number | undefined;
    let finalProgress = 0;
    play('abandon', 'easy', (sim) => {
      finalProgress = sim.payloads[0]!.progress;
      if (sim.getElapsed() >= 10 && afterDeparture === undefined) afterDeparture = finalProgress;
    });
    expect(afterDeparture).toBeGreaterThan(0);
    expect(finalProgress).toBe(afterDeparture);
  });

  it('moves the train only while more of ours are with it than theirs', () => {
    expect(leapfrogOnEasy().movedAgainstTheRule).toBe(0);
  });

  it('calls fresh troops after clearing the road', () => {
    const { lines } = lessonOn('easy');
    const clear = lines.find((change) => /road is clear/.test(change.text));
    expect(clear).toBeDefined();
    expect(lines.some((change) => /raiders|reserves/.test(change.text) && change.tick > clear!.tick)).toBe(true);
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
      expect(banner?.subtitle, reason).toMatch(/\S/);
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});


describe('Thornwood pressure opening', () => {
  it('brings the enemy into contact within fifteen seconds without an order', () => {
    const scenario = getScenario(ID)!;
    const definition = scenarioMatchDefinition(scenario, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    const observer = new PaceObserver(sim, { world: scenario.map.bounds });
    for (let tick = 0; tick < 15 * 60; tick++) { driver.runFrame(sim, DT, 1); observer.sample(); }
    const metrics = observer.finish();
    expect(metrics.firstContactSeconds).not.toBeNull();
    expect(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
  });
});

  it('loses an unattended baggage train before ninety seconds', () => {
    const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    for (let tick = 0; tick < 90 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.getMatchResult()?.winner).toBe('B');

  });

  it('waits for the escort order, then starts the cart', () => {
    const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    for (let tick = 0; tick < 4 * 60; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.payloads[0]!.progress).toBe(0);
    const company = sim.dots.filter((dot) => dot.entityId?.startsWith('wood-edge')).map((dot) => dot.id);
    driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: company }, path: [{ ...sim.payloads[0]!.pos }] });
    for (let tick = 0; tick < 8 * 60; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.payloads[0]!.progress).toBeGreaterThan(0);
  });

it('holds one combined road-clear and waiting-reserves instruction for a delayed lesson', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
  let blockSeen = false;
  for (let tick = 0; tick < 27 * 60; tick++) {
    for (const dot of sim.dots) dot.hp = 100;
    sim.step(DT);
    blockSeen ||= sim.dots.some(d => d.side === 'B' && inRegion(d.pos, 'road-block'));
  }
  expect(blockSeen).toBe(true);
  expect(sim.getMatchResult()).toBeNull();
  for (const dot of sim.dots.filter(d => d.side === 'B' && inRegion(d.pos, 'road-block'))) dot.hp = -1000;
  sim.step(DT);
  const clearLine = sim.getMatchStatus().objective!.text;
  expect(clearLine).toMatch(/road is clear/i);
  expect(clearLine).toMatch(/reserves are here/i);
  for (let tick = 0; tick < 5.95 * 60; tick++) {
    sim.step(DT);
    expect(sim.getMatchStatus().objective?.text).toBe(clearLine);
  }
  expect(sim.getMatchStatus().objective?.text).toMatch(/road is clear/i);
  const laterReserveAnnouncements = new Set<string>();
  for (let tick = 0; tick < 6 * 60; tick++) {
    sim.step(DT);
    const line = sim.getMatchStatus().objective?.text ?? '';
    if (/reserves are here/i.test(line)) laterReserveAnnouncements.add(line);
  }
  expect([...laterReserveAnnouncements]).toEqual([clearLine]);
});


it('brings pursuit into the moving baggage escort before the train escapes', () => {
  const pursuit = new Set<number>();
  let contactAt: number | undefined;
  follow('lesson', 'medium', (sim) => {
    for (const dot of sim.dots) if (dot.side === 'B' && near(dot.pos, entity('east-road').pos, 20)) pursuit.add(dot.id);
    const riders = sim.dots.filter(dot => pursuit.has(dot.id));
    const escort = sim.dots.filter(dot => dot.side === 'A' && near(dot.pos, sim.payloads[0]!.pos, 30));
    if (riders.some(rider => escort.some(guard => near(rider.pos, guard.pos, rider.radius + guard.radius + 0.1)))) contactAt ??= sim.getElapsed();
  });
  expect(contactAt).toBeDefined();
  expect(contactAt).toBeLessThanOrEqual(45);
});

it('gives the player a fresh reserve party during the pursuit without replacing the active surround lesson', () => {
  const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  for (let tick = 0; tick < 34 * 60; tick++) { for (const dot of sim.dots) dot.hp = 100; driver.runFrame(sim, DT, 1); }
  const known = new Set(sim.dots.filter(dot => dot.side === 'A').map(dot => dot.id));
  const lesson = sim.getMatchStatus().objective?.text;
  for (let tick = 0; tick < 2 * 60; tick++) { for (const dot of sim.dots) dot.hp = 100; driver.runFrame(sim, DT, 1); }
  const fresh = sim.dots.filter(dot => dot.side === 'A' && !known.has(dot.id));
  expect(fresh.length).toBeGreaterThan(0);
  expect(fresh.every(dot => dot.scripted !== true)).toBe(true);
  expect(sim.getMatchStatus().objective?.text).toBe(lesson);
  const start = new Map(fresh.map(dot => [dot.id, { ...dot.pos }]));
  driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: fresh.map(dot => dot.id) }, path: [WEST_FIELDS] });
  for (let tick = 0; tick < 4 * 60; tick++) driver.runFrame(sim, DT, 1);
  expect(sim.dots.filter(dot => start.has(dot.id)).some(dot => !near(dot.pos, start.get(dot.id)!, 10))).toBe(true);
});

it('takes the weaker occupied flank when the crossing strengths are reversed', () => {
  const crossingY = (fordStronger: boolean): number => {
    const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    let index = 0;
    for (const unit of definition.map!.entities) if (unit.kind === 'unit' && unit.id.startsWith('wood-edge')) {
      const atFord = fordStronger || index === 0;
      unit.pos = { x: (atFord ? 265 : 304) + (index % 3 - 1) * 4, y: (atFord ? 120 : 112) + (Math.floor(index++ / 3) - 0.5) * 4 };
    }
    const { sim } = createMatchSimulation(definition);
    sim.step(DT);
    const party = new Set(sim.dots.filter(dot => dot.side === 'B' && dot.pos.x > 410).map(dot => dot.id));
    for (let tick = 1; tick < 8.5 * 60; tick++) sim.step(DT);
    const living = sim.dots.filter(dot => party.has(dot.id));
    expect(living.length).toBeGreaterThan(0);
    return living.reduce((sum, dot) => sum + dot.pos.y, 0) / living.length;
  };
  expect(crossingY(false) - crossingY(true)).toBeGreaterThan(5);
});

it('loses a recorded prompt opening-only escort without further orders', () => {
  // First-timer seed1973: one delayed opening order with endpoint noise.
  const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
  const escort = sim.dots.filter(dot => dot.entityId?.startsWith('wood-edge')).map(dot => dot.id);
  for (let tick = 0; tick < 90 * 60 && sim.getMatchResult() === null; tick++) {
    if (tick === 91) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: escort },
      path: [{ x: 353.89676460437477, y: 119.99164069071412 }] });
    driver.runFrame(sim, DT, 1);
  }
  expect(sim.getMatchResult()?.winner).toBe('B');
}, 120_000);

it('sends a following company into combat while a responding escort escapes', () => {
  const following = new Set<number>();
  const seenEnemies = new Set<number>();
  let damagedInContact = false;
  const result = follow('lesson', 'medium', sim => {
    if (sim.getElapsed() >= 19.99 && sim.getElapsed() < 20.05) {
      // The party fielded on the twentieth second first stands just beyond the east edge, then walks in to the road.
      for (const dot of sim.dots) {
        if (dot.side === 'B' && !seenEnemies.has(dot.id) && near(dot.pos, entity('east-road').pos, 30)) following.add(dot.id);
      }
    }
    for (const dot of sim.dots) if (dot.side === 'B') seenEnemies.add(dot.id);
    const escort = sim.dots.filter(dot => dot.side === 'A');
    damagedInContact ||= sim.dots.some(dot => following.has(dot.id) && dot.hp < dot.maxHp &&
      escort.some(guard => near(dot.pos, guard.pos, dot.radius + guard.radius + 0.1)));
  });
  expect.soft(following.size).toBeGreaterThanOrEqual(2);
  expect.soft(damagedInContact).toBe(true);
  expect.soft(result).toEqual({ winner: 'A', reason: 'throughTheWood' });
}, 120_000);

describe('Thornwood teaches the surround that wins (playtest 4)', { timeout: 120_000 }, () => {
  it('is won on medium by the taught surround and lost by one crowd on the wagon, which the block holds off', () => {
    expect(follow('lesson', 'medium')?.winner).toBe('A');
    expect(follow('blob', 'medium')).toEqual({ winner: 'B', reason: 'blocked' });
  });

  it('takes about a minute and a half to see the train through', () => {
    let seconds = 0;
    const result = follow('lesson', 'medium', sim => { seconds = sim.getElapsed(); });
    expect(result?.winner).toBe('A');
    expect(seconds).toBeGreaterThanOrEqual(75);
    expect(seconds).toBeLessThanOrEqual(105);
  });

  it('shows the road clock on every lesson line, from the moment the block digs in', () => {
    const lines: { text: string; labels: string[] }[] = [];
    follow('lesson', 'medium', sim => {
      const o = sim.getMatchStatus().objective;
      if (o === undefined || lines.at(-1)?.text === o.text) return;
      lines.push({ text: o.text, labels: [o.progress, ...(o.also ?? [])].map(c => c?.label ?? '') });
    });
    const lesson = lines.filter(l => /roadblock/i.test(l.text));
    expect(lesson.length).toBe(1);
    for (const l of lesson) expect(l.labels, l.text).toContain('clear the road');
  });

  it('names the rearguard on the line before it can be overrun', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    sim.step(DT);
    expect(sim.getMatchStatus().objective?.text).toMatch(/rearguard/i);
    expect(getScenario(ID)!.ruleset.hud?.outcomes?.overrun).toMatch(/rearguard/i);
  });

  it('opens at most one new front in any 20 seconds and never more than two at once for the taught plan', () => {
    let fronts: FrontObserver | undefined;
    follow('lesson', 'medium', sim => { fronts ??= new FrontObserver(sim); fronts.sample(); });
    expect(fronts!.maxOpenedWithin(20)).toBeLessThanOrEqual(1);
    expect(fronts!.maxLive).toBeLessThanOrEqual(2);
  });
});

describe('thornwood: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('thornwood', { overrun: /lose the rearguard/i,
    goal: /get my wagon to the west fields/i,
    caught: /before they catch us/i,
    blocked: /75 seconds to clear.*roadblock/i,
  }));
  it('never talks about controls', () => expectNoControlWords('thornwood'));
});
