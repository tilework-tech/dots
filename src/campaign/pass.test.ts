import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Vec2 } from '../core/index';
import { applyMoveOrder } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { PaceObserver, type PaceMetrics, type PacePrompt } from './pace.testkit';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 6;

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario('pass')!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Greyfang Pass map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

/** Whether `p` lies inside the region `id` (rect or circle). */
function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  if (r.radius !== undefined) return Math.hypot(p.x - r.pos.x, p.y - r.pos.y) <= r.radius;
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

function dist(p: Vec2, q: Vec2): number {
  return Math.hypot(p.x - q.x, p.y - q.y);
}

function centroid(dots: readonly Dot[]): Vec2 {
  const n = Math.max(1, dots.length);
  return { x: dots.reduce((s, d) => s + d.pos.x, 0) / n, y: dots.reduce((s, d) => s + d.pos.y, 0) / n };
}

const PLANS = entity('plans') as unknown as { home: Vec2 };
/** Every enemy soldier asleep in the camp at the start. */
const CAMP_SIZE = getScenario('pass')!.map.entities.filter((e) => e.kind === 'unit' && e.side === 'B' && inRegion(e.pos, 'camp')).length;

/**
 * One step of the squad's night, as a player would give it:
 * - `go`: walk to a point (one leg; the step ends once the squad is there);
 * - `strike`: close on a watchman together, re-aimed every quarter second, until he is dead —
 *   or on several at once, the squad split evenly between them, until all are dead;
 * - `waitFor`: stand until a watchman walking towards `near` is within `within` of it (a patrol coming on);
 * - `grab`: walk onto the plans until a ranger carries them;
 * - `hold`: stand for some seconds;
 * - `leave`: send the last `count` rangers to `at` and give the rest of the steps to the others.
 */
type Step =
  | { go: Vec2 }
  | { strike: string | string[] }
  | { waitFor: string; near: Vec2; within: number }
  | { grab: true }
  | { hold: number }
  | { leave: number; at: Vec2 };

/** In by the goat track: ambush its patrol, cut down the postern guard, clear the map room. */
const BY_THE_TRACK: Step[] = [
  { go: { x: 40, y: 46 } },
  { waitFor: 'track-patrol', near: { x: 84, y: 46 }, within: 80 },
  { go: { x: 84, y: 46 } },
  { strike: 'track-patrol' },
  { go: { x: 300, y: 46 } },
  { go: { x: 318, y: 60 } },
  { strike: 'postern-guard' },
  { strike: 'map-room-guard-1' },
  { grab: true },
];

/** Back out the way the squad came, and west to friendly ground. */
const OUT_BY_THE_TRACK: Step[] = [
  { go: { x: 318, y: 66 } },
  { go: { x: 300, y: 46 } },
  { go: { x: 40, y: 46 } },
  { go: { x: 2, y: 60 } },
];

interface Night {
  result: MatchResult | null;
  /** Each distinct objective line, in the order shown, with the second it appeared. */
  lines: { text: string; at: number }[];
  /** Seconds into the mission the result came. */
  seconds: number;
  /** The second a ranger first picked up the plans. */
  plansTakenAt: number | undefined;
}

/** Play the night through the steps with the real AI on the enemy side. */
function playPass(steps: readonly Step[], tier: AiTier = 'medium', seed = 3, watch?: (sim: ReturnType<typeof createMatchSimulation>['sim']) => void): Night {
  const def = scenarioMatchDefinition(getScenario('pass')!, seed, tier);
  const { sim } = createMatchSimulation(def);
  watch?.(sim);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const leftBehind = new Set<number>();
  const squad = (): Dot[] => sim.dots.filter((d) => d.side === 'A' && !leftBehind.has(d.id));
  const watchman = (id: string): Dot | undefined => {
    entity(id);
    return sim.dots.find((d) => d.entityId === id);
  };
  const plans = (): { pos: Vec2; carrier: number | null } => sim.flags.find((f) => f.id === 'plans')!;
  const order = (dots: readonly Dot[], to: Vec2): void => {
    if (dots.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path: [to] });
  };
  const night: Night = { result: null, lines: [], seconds: 0, plansTakenAt: undefined };
  let at = -1;
  let started = 0;
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    const step = steps[at];
    let done = at < 0;
    if (step !== undefined && t % 15 === 0) {
      if ('go' in step) done = dist(centroid(squad()), step.go) < 6 || squad().every((d) => d.arrived);
      else if ('strike' in step) {
        const targets = (Array.isArray(step.strike) ? step.strike : [step.strike]).flatMap((id) => watchman(id) ?? []);
        if (targets.length === 0) done = true;
        else {
          const all = squad();
          targets.forEach((target, i) => order(all.filter((_, k) => k % targets.length === i), target.pos));
        }
      } else if ('waitFor' in step) {
        const patrol = watchman(step.waitFor);
        const coming = patrol !== undefined && patrol.vel.x * (step.near.x - patrol.pos.x) + patrol.vel.y * (step.near.y - patrol.pos.y) > 0;
        done = patrol === undefined || (coming && dist(patrol.pos, step.near) <= step.within);
      } else if ('grab' in step) {
        const carrier = plans().carrier;
        done = carrier !== null && squad().some((d) => d.id === carrier);
        if (!done) order(squad(), plans().pos);
      } else if ('hold' in step) done = t - started >= step.hold * 60;
      else done = true;
    }
    if (done && at < steps.length) {
      at += 1;
      started = t;
      const next = steps[at];
      if (next !== undefined && 'go' in next) order(squad(), next.go);
      if (next !== undefined && 'leave' in next) {
        const going = squad().slice(-next.leave);
        order(going, next.at);
        for (const d of going) leftBehind.add(d.id);
      }
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
    night.seconds = (t + 1) / 60;
    const objective = sim.getMatchStatus().objective;
    if (objective !== undefined && night.lines[night.lines.length - 1]?.text !== objective.text) {
      night.lines.push({ text: objective.text, at: night.seconds });
    }
    if (night.plansTakenAt === undefined && plans().carrier !== null) night.plansTakenAt = night.seconds;
  }
  night.result = sim.getMatchResult();
  return night;
}

/** A fresh night with no AI, stepped by hand: for placing rangers exactly. */
function standingNight(): { sim: ReturnType<typeof createMatchSimulation>['sim']; ranger: Dot; text: () => string | undefined } {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('pass')!, 1, 'medium'));
  sim.step(DT);
  const ranger = sim.dots.find((d) => d.entityId === 'ranger-1')!;
  return { sim, ranger, text: () => sim.getMatchStatus().objective?.text };
}

/** Put a dot at `p`, standing. */
function place(dot: Dot, p: Vec2): void {
  dot.pos = { ...p };
  dot.vel = { x: 0, y: 0 };
  dot.target = null;
}

/**
 * A spot in sight of a road tower's watchman, who is walled in up his tower and so cannot
 * come after a ranger put there: the ranger stays where he is put.
 */
function inTowerSight(sim: ReturnType<typeof createMatchSimulation>['sim']): Vec2 {
  const tower = sim.dots.find((d) => d.entityId === 'tower-road-south')!;
  return { x: tower.pos.x - 18, y: tower.pos.y };
}

let stolen: Night | undefined;

/** The Medium-tier night in by the goat track and straight back out the same way. */
function byTheTrack(): Night {
  stolen ??= playPass([...BY_THE_TRACK, ...OUT_BY_THE_TRACK]);
  return stolen;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Greyfang Pass', { timeout: 120_000 }, () => {
  let pace: PaceMetrics | undefined;
  const raidPace = (): PaceMetrics => {
    if (pace !== undefined) return pace;
    let observer: PaceObserver | undefined;
    playPass([...BY_THE_TRACK, ...OUT_BY_THE_TRACK], 'medium', 3, (sim) => {
      observer ??= new PaceObserver(sim, { world: getScenario('pass')!.map.bounds });
      observer.sample();
    });
    pace = observer!.finish();
    return pace;
  };
  const threatGap = (metrics: PaceMetrics, kind: PacePrompt['kind']): number => {
    let previous = metrics.firstContactSeconds!;
    let gap = 0;
    for (const prompt of metrics.prompts.filter((p) => p.kind === kind && p.seconds >= previous)) {
      gap = Math.max(gap, prompt.seconds - previous);
      previous = prompt.seconds;
    }
    return Math.max(gap, metrics.durationSeconds - previous);
  };

  it('brings the Medium raiding party into its first fight within fifteen seconds', () => {
    expect(raidPace().firstContactSeconds).not.toBeNull();
    expect(raidPace().firstContactSeconds).toBeLessThanOrEqual(15);
  });

  it('keeps fresh enemy parties and newly visible threats within twenty seconds throughout the Medium raid', () => {
    const metrics = raidPace();
    expect(threatGap(metrics, 'enemy-spawn')).toBeLessThanOrEqual(20);
    expect(threatGap(metrics, 'enemy-visible')).toBeLessThanOrEqual(20);
    expect(metrics.maxPromptGapSeconds).toBeLessThanOrEqual(20);
    expect(metrics.maxVisiblePromptGapSeconds).toBeLessThanOrEqual(20);
  });

  it('is won on Medium by stealing the plans together and carrying them west by the track', () => {
    expect(byTheTrack().result).toEqual({ winner: 'A', reason: 'escaped' });
  });

  it('starts quiet: the camp asleep', () => {
    const def = scenarioMatchDefinition(getScenario('pass')!, 1, 'medium');
    const { sim } = createMatchSimulation(def);
    const camp = (): Vec2[] => sim.dots.filter((d) => d.side === 'B' && inRegion(d.pos, 'camp')).map((d) => ({ ...d.pos }));
    const driver = new SinglePlayerDriver(
      new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }),
    );
    driver.runFrame(sim, DT, 1);
    const before = camp();
    for (let t = 0; t < 60 * 10; t++) driver.runFrame(sim, DT, 1);

    expect(camp().length).toBe(CAMP_SIZE);
    camp().forEach((p, i) => expect(dist(p, before[i]!)).toBeLessThan(0.5));
    expect(sim.getMatchResult()).toBeNull();
  });

  it('tells the squad each time a watchman sees it, and when no one does', () => {
    const { lines } = byTheTrack();
    const beforeTheft = lines.slice(0, lines.findIndex((l) => /bring the plans back/i.test(l.text)));
    const sightings = beforeTheft.flatMap((l, i) => (/seen you/i.test(l.text) ? [i] : []));

    // The last sighting may run on into the theft, which keeps the warning up (tested below).
    expect(sightings.length).toBeGreaterThanOrEqual(2);
    for (const i of sightings.slice(0, -1)) expect(beforeTheft[i + 1]?.text).toMatch(/steal the plans/i);
  });

  it('raises the alarm when a ranger backs away from a watchman instead of cutting him down: the watchman follows him', () => {
    const { sim, ranger, text } = standingNight();
    const guard = sim.dots.find((d) => d.entityId === 'gorge-guard')!;
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, { x: guard.pos.x - 10, y: guard.pos.y });
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: [ranger.id] }, path: [{ x: 30, y: guard.pos.y }] }, sim.navGrid);

    const post = { ...guard.pos };

    for (let t = 0; t < 10 * 60 && !/alarm is up/i.test(text() ?? ''); t++) sim.step(DT);

    expect(text()).toMatch(/alarm is up/i);
    expect(dist(guard.pos, post)).toBeGreaterThan(30);
  });

  it('rings every watchman on the map at exactly the distance at which he sees the squad', () => {
    const rings = getScenario('pass')!.ruleset.hud?.sightRings ?? [];
    const watchmen = getScenario('pass')!.map.entities.filter((e) => e.kind === 'unit' && e.side === 'B').map((e) => e.id);

    expect(rings.map((r) => r.entityId).sort()).toEqual([...watchmen].sort());
    for (const id of ['gorge-guard', 'track-patrol', 'tower-gate']) {
      const ring = rings.find((r) => r.entityId === id)!;
      for (const [offset, sees] of [[ring.radius - 1.5, true], [ring.radius + 1.5, false]] as const) {
        const { sim, ranger, text } = standingNight();
        const guard = sim.dots.find((d) => d.entityId === id)!;
        for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
        place(ranger, { x: guard.pos.x, y: guard.pos.y - offset });
        guard.vel = { x: 0, y: 0 };
        sim.step(DT);
        expect(/seen you/i.test(text() ?? ''), `${id} at ${offset}`).toBe(sees);
      }
    }
  });

  it('keeps the warning up while a watchman sees the squad, even across a moment out of his sight', () => {
    const { sim, ranger, text } = standingNight();
    const near = inTowerSight(sim);

    place(ranger, near);
    sim.step(DT);
    expect(text()).toMatch(/seen you/i);
    place(ranger, { x: 20, y: 130 });
    sim.step(DT);
    place(ranger, near);
    for (let t = 0; t < 5; t++) sim.step(DT);

    expect(text()).toMatch(/seen you/i);
  });

  it('keeps the warning up when the plans are taken under a watchman’s eye, and moves on once no one sees', () => {
    const { sim, ranger, text } = standingNight();
    const watchman = sim.dots.find((d) => d.entityId === 'map-room-guard-1')!;
    place(watchman, { x: PLANS.home.x + 10, y: PLANS.home.y });

    place(ranger, PLANS.home);
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.flags.find((f) => f.id === 'plans')!.carrier).toBe(ranger.id);
    expect(text()).toMatch(/seen you/i);

    place(ranger, { x: 320, y: 30 });
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(text()).toMatch(/bring the plans back/i);
  });

  it('is not won until the plans themselves reach friendly ground, however many rangers wait there', () => {
    const { sim, ranger } = standingNight();
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 4, y: 20 });
    place(ranger, PLANS.home);
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.flags.find((f) => f.id === 'plans')!.carrier).toBe(ranger.id);
    expect(sim.getMatchResult()).toBeNull();
    place(ranger, { x: 4, y: 20 });
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'escaped' });
  });

  it('finds the theft 45 s after the plans are taken when the squad lingers in the fort, out of sight', () => {
    const { sim, ranger, text } = standingNight();
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, PLANS.home);
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.flags.find((f) => f.id === 'plans')!.carrier).toBe(ranger.id);
    place(ranger, { x: 390, y: 20 });
    for (let t = 0; t < 44 * 60; t++) sim.step(DT);
    expect(text()).not.toMatch(/alarm is up/i);
    for (let t = 0; t < 61; t++) sim.step(DT);
    expect(text()).toMatch(/alarm is up/i);
  });

  it('finds the theft once the plans are carried halfway home, level with Eagle Rock, though no one has seen the squad', () => {
    const { sim, ranger, text } = standingNight();
    const rock = entity('eagle-rock').pos;
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, PLANS.home);
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.flags.find((f) => f.id === 'plans')!.carrier).toBe(ranger.id);

    place(ranger, { x: rock.x + 12, y: rock.y });
    for (let t = 0; t < 30; t++) sim.step(DT);
    expect(text()).toMatch(/bring the plans back/i);
    expect(text()).not.toMatch(/alarm/i);

    place(ranger, { x: rock.x - 8, y: rock.y });
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(sim.flags.find((f) => f.id === 'plans')!.carrier).toBe(ranger.id);
    expect(text()).toMatch(/alarm is up/i);
  });

  it('raises the alarm once watchmen have seen the squad for 7 s, the count fading while no one sees it', () => {
    const { sim, ranger, text } = standingNight();
    const near = inTowerSight(sim);
    const run = (seconds: number): void => {
      for (let t = 0; t < seconds * 60; t++) sim.step(DT);
    };

    // Four seconds seen, six out of sight (two fade), then seen again: 2 + 4.5 is short of 7, one more is not.
    place(ranger, near);
    run(4);
    place(ranger, { x: 20, y: 130 });
    run(6);
    place(ranger, near);
    run(4.5);
    expect(text()).toMatch(/seen you/i);
    run(1);
    expect(text()).toMatch(/alarm is up/i);
  });

  it('lets the watch forget a squad that slips out of sight long enough: seen, hidden three times as long, and seen again raises no alarm', () => {
    const { sim, ranger, text } = standingNight();
    const near = inTowerSight(sim);
    const run = (seconds: number): void => {
      for (let t = 0; t < seconds * 60; t++) sim.step(DT);
    };

    place(ranger, near);
    run(5);
    place(ranger, { x: 20, y: 130 });
    run(15);
    place(ranger, near);
    run(5);

    expect(text()).toMatch(/seen you/i);
  });

  it('shows on the objective line how near the alarm is, before it goes up', () => {
    const { sim, ranger } = standingNight();
    const grace = getScenario('pass')!.ruleset.timers.find((t) => t.id === 'seen')!.startTicks / 60;
    const count = () => sim.getMatchStatus().objective?.progress;

    expect(count()).toMatchObject({ done: 0, target: grace });
    place(ranger, inTowerSight(sim));
    for (let t = 0; t < 5 * 60 + 10; t++) sim.step(DT);
    expect(count()).toMatchObject({ done: 5, target: grace });
    for (let t = 0; t < 8 * 60; t++) sim.step(DT);
    expect(sim.getMatchStatus().objective?.text).toMatch(/alarm is up/i);
    expect(sim.getMatchStatus().overtime).toBe(false);
  });

  it('turns the guard out of the map room after the squad on the alarm', () => {
    const { sim, ranger } = standingNight();
    place(ranger, inTowerSight(sim));
    const newcomers = (): Dot[] => sim.dots.filter((d) => d.side === 'B' && d.entityId === undefined);

    const atDoor = (): Dot[] => newcomers().filter((d) => dist(d.pos, entity('guardroom').pos) < 10);
    for (let t = 0; atDoor().length === 0 && t < 30 * 60; t++) sim.step(DT);
    const turnedOut = atDoor().map((d) => d.id);
    expect(turnedOut.length).toBeGreaterThan(0);
    const turnout = (): Dot[] => sim.dots.filter((d) => turnedOut.includes(d.id));
    for (let s = 0; s < 20 * 60; s++) sim.step(DT);
    expect(turnout().length, 'the guard is still standing').toBeGreaterThan(0);
    expect(dist(centroid(turnout()), PLANS.home), 'the guard has left the map room after the squad').toBeGreaterThan(60);
  });

  it('is lost when the riders seal the pass mouth, their ride\u2019s length after the alarm, with the plans still in the pass', () => {
    const { sim, ranger, text } = standingNight();
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, inTowerSight(sim));
    const ride = getScenario('pass')!.ruleset.timers.find((r) => r.id === 'sealed')!.startTicks;

    let t = 0;
    for (; !/alarm is up/i.test(text() ?? ''); t++) sim.step(DT);
    const alarm = t;
    for (; sim.getMatchResult() === null && t < alarm + ride + 10 * 60; t++) sim.step(DT);

    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'sealed' });
    expect((t - alarm) / 60).toBeCloseTo(ride / 60, 0);
  });

  it('is lost at dawn, two and a half minutes in, when the squad never goes in', () => {
    const night = playPass([{ hold: 1000 }]);

    expect(night.result).toEqual({ winner: 'B', reason: 'dawn' });
    expect(night.seconds).toBeLessThanOrEqual(150);
    expect(night.seconds).toBeCloseTo(getScenario('pass')!.timeLimit, 1);
  });

  it('has a watchman walk after a ranger who comes into his ring, away from his post', () => {
    const { sim, ranger } = standingNight();
    const guard = sim.dots.find((d) => d.entityId === 'gorge-guard')!;
    const post = { ...guard.pos };
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, { x: post.x + 12, y: post.y });

    for (let t = 0; t < 60; t++) sim.step(DT);

    expect(dist(guard.pos, post)).toBeGreaterThan(3);
    expect(dist(guard.pos, ranger.pos)).toBeLessThan(12);
  });

  it('has the watch follow no one once the alarm is up', () => {
    const { sim, ranger, text } = standingNight();
    const rock = entity('eagle-rock').pos;
    for (const d of sim.dots) if (d.side === 'A' && d !== ranger) place(d, { x: 2, y: 2 });
    place(ranger, PLANS.home);
    for (let t = 0; t < 3; t++) sim.step(DT);
    place(ranger, { x: rock.x - 8, y: rock.y });
    for (let t = 0; t < 3; t++) sim.step(DT);
    expect(text()).toMatch(/alarm is up/i);

    const guard = sim.dots.find((d) => d.entityId === 'gorge-guard')!;
    const post = { ...guard.pos };
    const other = sim.dots.find((d) => d.side === 'A' && d !== ranger)!;
    // Inside his sight, but outside the campaign pace's 12-unit waiting watch, which any dug-in post keeps.
    place(other, { x: post.x + 13, y: post.y });
    for (let t = 0; t < 60; t++) sim.step(DT);

    expect(dist(guard.pos, post)).toBeLessThan(0.5);
  });

  it('is not lost while a single ranger lives, and lost once every one has fallen', () => {
    const { sim } = standingNight();
    const squad = sim.dots.filter((d) => d.side === 'A');
    for (const d of squad) place(d, { x: 20, y: 130 });

    for (const d of squad.slice(0, -1)) d.hp = 0;
    for (let t = 0; t < 10; t++) sim.step(DT);
    expect(sim.dots.filter((d) => d.side === 'A').length).toBe(1);
    expect(sim.getMatchResult()).toBeNull();

    squad[squad.length - 1]!.hp = 0;
    for (let t = 0; t < 10; t++) sim.step(DT);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'squadLost' });
  });

  it('has banner text for every way the mission can end', () => {
    const outcomes = getScenario('pass')!.ruleset.hud?.outcomes ?? {};
    for (const reason of ['escaped', 'squadLost', 'dawn', 'sealed']) {
      const banner = hudViewModel({
        timeRemaining: 0,
        sides: [],
        localTeam: 'A',
        result: { winner: reason === 'escaped' ? 'A' : 'B', reason },
        disconnected: false,
        overtime: false,
        outcomes,
      }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});


it('playtest 4 warns immediately when the plans fall from their carrier', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('pass')!, 3, 'medium'));
  sim.step(DT);
  const flag = sim.flags.find(f => f.id === 'plans')!;
  const carrier = sim.dots.find(d => d.side === 'A')!;
  flag.carrier = carrier.id;
  flag.pos = { ...carrier.pos };
  sim.step(DT);
  carrier.hp = 0;
  sim.step(DT);
  expect(sim.getNotices().some(n => /plans are down.*ranger.*scroll/i.test(n.text))).toBe(true);
  expect(sim.getDialogue().some(e => e.lines.some(l => l.speaker === 'tam' && /carrier is down.*plans/i.test(l.text)))).toBe(true);
});

describe('pass dialogue', () => {
  it('opens with a pausing spoken order from the cast that rings the first place to go', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('pass')!, 1, 'medium'));
    sim.step(1 / 60);
    const [opening] = sim.getDialogue();
    expect(opening).toMatchObject({ order: true, pause: true, target: { regionId: 'eagle-rock' } });
    expect(opening!.lines[0]!.speaker).toBe('tam');
  });
});

describe('pass: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('pass', { goal: /touch the scroll in the map room.*bring.*plans west/i, dawn: /before dawn/i, sealed: /30 seconds.*riders seal the pass/i, squadLost: /last ranger dies/i }));
  it('never talks about controls', () => expectNoControlWords('pass'));
});
