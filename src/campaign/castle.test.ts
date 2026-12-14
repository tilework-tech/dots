import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { PaceObserver } from './pace.testkit';
import type { PaceMetrics } from './pace.testkit';
import { scenarioMatchDefinition } from './scenario';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

const ID = 'castle';
const DT = 1 / 60;
const MAX_SECONDS = 260;

type Gate = 'north' | 'east' | 'south';
const GATES: readonly Gate[] = ['north', 'east', 'south'];
/** The feet of the walls each gate's men answer for: the gate's own, and the curtain beside it that sappers mine. */
const FEET: Record<Gate, string[]> = { north: ['north-gate-foot', 'nw-wall-foot'], east: ['east-gate-foot', 'se-wall-foot'], south: ['south-gate-foot'] };

function entity(id: string): { pos: Vec2; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Kingsgate map has no entity '${id}'`);
  return found as { pos: Vec2; radius?: number };
}
const at = (id: string): Vec2 => ({ ...entity(id).pos });
const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);
const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
const ours = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'A' && d.role !== 'civilian' && d.scripted !== true);
const rams = (sim: Simulation): Dot[] => sim.dots.filter((d) => d.side === 'B' && d.role === 'civilian');
const centre = (dots: readonly Dot[]): Vec2 => ({ x: dots.reduce((n, d) => n + d.pos.x, 0) / dots.length, y: dots.reduce((n, d) => n + d.pos.y, 0) / dots.length });

/** Every counter on the objective line: its label and its `done / target`. */
function counters(sim: Simulation): { label?: string; done: number; target?: number }[] {
  const o = sim.getMatchStatus().objective;
  return [o?.progress, ...(o?.also ?? [])].filter((c): c is NonNullable<typeof c> => c !== null && c !== undefined);
}
const breaches = (sim: Simulation): number | undefined => counters(sim).find((c) => c.label === 'breaches')?.done;

interface Game {
  sim: Simulation;
  order(dots: readonly Dot[], path: Vec2[]): void;
  step(): void;
}

function game(tier: AiTier): Game {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  return {
    sim,
    order: (dots, path) => {
      if (dots.length > 0) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: dots.map((d) => d.id) }, path });
    },
    step: () => driver.runFrame(sim, DT, 1),
  };
}

/** Run until the match ends (or `seconds` pass), calling `plan` before every tick. */
function run(g: Game, plan: (g: Game, tick: number) => void, seconds = MAX_SECONDS, watch?: (sim: Simulation) => void): MatchResult | null {
  for (let t = 0; t < seconds * 60 && g.sim.getMatchResult() === null; t++) {
    plan(g, t);
    g.step();
    watch?.(g.sim);
  }
  return g.sim.getMatchResult();
}

/** The garrison split in thirds, one for each road gate, in the order of their ids. */
function thirds(sim: Simulation): Map<number, Gate> {
  return new Map(ours(sim).map((d, i) => [d.id, GATES[i % 3]!]));
}

/** Townsfolk taken into the keep the moment they come on, so their loss never ends a game that tests the siege. */
function shelterTownsfolk(sim: Simulation): void {
  for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian') d.pos = at('keep-hall');
}

/**
 * A garrison that reacts: until the gates shut, a third of it screens each road head (the militia
 * join the east third); then each third waits in its gate's yard, sallies by its postern at any ram
 * or sapper at its gate or wall and comes back in, and steps out of a gateway the archers mark. The
 * King's vanguard and host go for the nearest enemy outside the walls.
 */
function reactingPlan(): (g: Game, tick: number) => void {
  let groups: Map<number, Gate> | null = null;
  const sallying = new Map<Gate, boolean>();
  return (g, tick) => {
    if (tick % 30 !== 0) return;
    const { sim } = g;
    groups ??= thirds(sim);
    const shut = sim.getElapsed() >= 55;
    for (const d of ours(sim)) if (!groups.has(d.id) && sim.getElapsed() < 60) groups.set(d.id, 'east');
    const marked = new Set(sim.getBombardments().map((b) => b.regionId));
    for (const gate of GATES) {
      const men = ours(sim).filter((d) => groups!.get(d.id) === gate);
      if (men.length === 0) continue;
      if (!shut) {
        const raider = sim.dots.find((d) => d.side === 'B' && dist(d.pos, at(`${gate}-road-head`)) < 30);
        g.order(men, [raider?.pos ?? at(`${gate}-road-head`)]);
        continue;
      }
      const inside = dist(centre(men), at('keep-hall')) < 55;
      const engines = rams(sim).filter((d) => FEET[gate].some((f) => dist(d.pos, at(f)) < 30));
      if (engines.length > 0) {
        sallying.set(gate, true);
        g.order(men, inside ? [centre(men), at(`${gate}-postern`), engines[0]!.pos] : [engines[0]!.pos]);
      } else if (sallying.get(gate) === true || !inside) {
        sallying.set(gate, false);
        g.order(men, [centre(men), at(`${gate}-postern`), at(`${gate}-yard`)]);
      } else if (marked.has(`${gate}-gateway`)) {
        g.order(men, [at('bailey')]);
      } else {
        const intruder = sim.dots.find((d) => d.side === 'B' && d.role !== 'civilian' && dist(d.pos, at(`${gate}-yard`)) < 30);
        g.order(men, [intruder?.pos ?? at(`${gate}-yard`)]);
      }
    }
    const field = ours(sim).filter((d) => !groups!.has(d.id));
    if (field.length > 0) {
      const enemy = sim.dots.filter((d) => d.side === 'B' && d.guard === undefined && dist(d.pos, at('keep-hall')) > 50 && dist(d.pos, at('keep-hall')) < 130)
        .sort((a, b) => dist(a.pos, centre(field)) - dist(b.pos, centre(field)))[0];
      g.order(field, [enemy?.pos ?? at('west-yard')]);
    }
  };
}

/** One order at the start, then nothing: the garrison parked in thirds on the given places. */
function parkAt(places: (gate: Gate) => string): (g: Game, tick: number) => void {
  return (g, tick) => {
    if (tick !== 0) return;
    const groups = thirds(g.sim);
    for (const gate of GATES) g.order(ours(g.sim).filter((d) => groups.get(d.id) === gate), [at(places(gate))]);
  };
}

// Each case plays the mission headlessly; a whole siege is a few hundred thousand ticks of a busy battle.
describe('Kingsgate castle mission', { timeout: 480_000 }, () => {
  it('opens with townsfolk on all three roads, and raiders out after them once there is time to read the order', () => {
    const g = game('medium');
    let raidersAt: number | null = null;
    run(g, () => {}, 13.5, (sim) => {
      if (raidersAt === null && /raiders are outside/i.test(line(sim))) raidersAt = sim.getElapsed();
    });
    const townsfolk = g.sim.dots.filter((d) => d.side === 'A' && d.role === 'civilian');
    const roads = new Set(townsfolk.map((d) => GATES.reduce((best, gate) => dist(d.pos, at(`${gate}-road-head`)) < dist(d.pos, at(`${best}-road-head`)) ? gate : best)));

    expect(townsfolk.length).toBe(15);
    expect([...roads].sort()).toEqual(['east', 'north', 'south']);
    expect(raidersAt).not.toBeNull();
    expect(raidersAt!).toBeGreaterThanOrEqual(8);
    expect(raidersAt!).toBeLessThanOrEqual(13);
    expect(line(g.sim)).toMatch(/raiders are outside/i);
  });

  it('is lost on medium within two minutes when nobody moves', () => {
    // The townsfolk fall one at a time (a loss pool), so the town is overrun before the seventh is lost.
    const g = game('medium');
    const result = run(g, () => {});

    expect(result?.winner).toBe('B');
    expect(g.sim.getElapsed()).toBeLessThanOrEqual(120);
  });

  it('is lost on medium when the garrison parks in thirds at the three gatehouses', () => {
    expect(run(game('medium'), parkAt((gate) => `${gate}-gatehouse`))?.winner).toBe('B');
  });

  it('is lost on medium when the garrison screens the roads, then parks in the gate yards once the gates shut', () => {
    const screen = reactingPlan();
    const g = game('medium');
    let groups: Map<number, Gate> | null = null;
    const result = run(g, (game, tick) => {
      if (game.sim.getElapsed() < 50) return screen(game, tick);
      if (groups !== null) return;
      groups = thirds(game.sim);
      for (const gate of GATES) game.order(ours(game.sim).filter((d) => groups!.get(d.id) === gate), [at(`${gate}-yard`)]);
    });

    expect(result).toEqual({ winner: 'B', reason: 'breached' });
  });

  it('is won by a garrison that screens the roads, then sallies at every ram and sapper', () => {
    for (const tier of ['easy', 'medium'] as const) {
      expect(run(game(tier), reactingPlan()), tier).toEqual({ winner: 'A', reason: 'broken' });
    }
  });

  it('sends an assault at whichever of its gates has fewer of ours in its gateway', () => {
    const rammed = (heldGate: Gate): Gate | undefined => {
      const g = game('easy');
      let gate: Gate | undefined;
      run(g, (game) => {
        shelterTownsfolk(game.sim);
        const s = game.sim.getElapsed();
        if (s > 50 && s < 62) for (const d of ours(game.sim)) d.pos = { x: at(`${heldGate}-yard`).x + (d.id % 5) - 2, y: at(`${heldGate}-yard`).y + (d.id % 3) - 1 };
      }, 85, (sim) => {
        gate ??= GATES.find((g) => rams(sim).some((d) => dist(d.pos, at(`${g}-gate-foot`)) < 5));
      });
      return gate;
    };

    // The first assault's camp chooses between the north and east gates.
    expect(rammed('north')).toBe('east');
    expect(rammed('east')).toBe('north');
  });

  it('counts each gate battered down and each wall mined down as a breach, and three breaches lose Kingsgate', () => {
    const g = game('easy');
    const seen: number[] = [];
    let wallDown = false;
    let gateDown = false;
    // The garrison stands in the keep and cannot fall, so only the breaches can end the game.
    const result = run(g, (game, tick) => {
      shelterTownsfolk(game.sim);
      for (const d of ours(game.sim)) d.hp = d.maxHp;
      if (tick === 0) game.order(ours(game.sim), [at('keep-hall')]);
    }, MAX_SECONDS, (sim) => {
      const now = breaches(sim);
      if (now !== undefined && now !== seen[seen.length - 1]) seen.push(now);
      wallDown ||= /wall is down/i.test(line(sim));
      gateDown ||= /gate has fallen/i.test(line(sim));
    });

    expect(result).toEqual({ winner: 'B', reason: 'breached' });
    expect(seen.slice(0, 3)).toEqual([0, 1, 2]);
    expect(wallDown).toBe(true);
    expect(gateDown).toBe(true);
  });

  it('takes the rams out of a camp’s assaults once its ram park is burned, and calls off its next assault', () => {
    const g = game('easy');
    let burnedAt: number | null = null;
    const northRams: number[] = [];
    const eastRams: number[] = [];
    const seen = new Set<number>();
    const northEscortAt60: number[] = [];
    run(g, (game, tick) => {
      shelterTownsfolk(game.sim);
      // Sent at 20 s, so the camp's quiet is still running at its first assault (60 s).
      if (tick === 20 * 60) game.order(ours(game.sim), [at('north-ram-park')]);
    }, 135, (sim) => {
      if (burnedAt === null && sim.capturePoints.find((p) => p.id === 'north-ram-park')!.owner === 'A') burnedAt = sim.getElapsed();
      // Rams come out at an assault's beat (the north camp's at 60 s and 120 s, the east camp's at 80 s); sappers come at other times.
      for (const d of sim.dots) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        if (d.side === 'B' && d.role !== 'civilian' && sim.getElapsed() >= 60 && sim.getElapsed() < 62 && dist(d.pos, at('north-camp-gate')) < 8) northEscortAt60.push(d.id);
      }
      const beat = [60, 80, 120].some((t) => sim.getElapsed() >= t && sim.getElapsed() < t + 2);
      if (beat) for (const d of rams(sim)) {
        if (dist(d.pos, at('north-camp-gate')) < 6 && !northRams.includes(d.id)) northRams.push(d.id);
        if (dist(d.pos, at('east-camp-gate')) < 6 && !eastRams.includes(d.id)) eastRams.push(d.id);
      }
    });

    expect(burnedAt).not.toBeNull();
    expect(burnedAt!).toBeLessThan(55);
    expect(northEscortAt60).toEqual([]);
    expect(northRams).toEqual([]);
    expect(eastRams.length).toBeGreaterThan(0);
  });

  it('aims the archers at the gateway that holds the most of ours, after a warning', () => {
    const g = game('easy');
    const aimed: { regionId: string; warning: boolean }[] = [];
    run(g, (game, tick) => {
      shelterTownsfolk(game.sim);
      if (tick === 0) {
        const all = ours(game.sim);
        game.order(all.slice(0, 20), [at('south-yard')]);
        game.order(all.slice(20), [at('north-yard')]);
      }
    }, 80, (sim) => {
      for (const b of sim.getBombardments()) if (!aimed.some((a) => a.regionId === b.regionId)) aimed.push({ regionId: b.regionId, warning: b.warningTicks > 0 });
    });

    expect(aimed).toEqual([{ regionId: 'south-gateway', warning: true }]);
  });

  it('shows its loss limits on the line from the start and once the gates shut', () => {
    const g = game('medium');
    run(g, () => {}, 1);
    expect(counters(g.sim)).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'lost', target: 7 }),
      expect.objectContaining({ label: 'gates shut' }),
      expect.objectContaining({ label: 'breaches', done: 0, target: 3 }),
    ]));

    const sheltered = game('medium');
    run(sheltered, (game) => shelterTownsfolk(game.sim), 57);
    expect(line(sheltered.sim)).toMatch(/gates are shut/i);
    expect(counters(sheltered.sim)).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'breaches', target: 3 }),
      expect.objectContaining({ label: 'their assault breaks' }),
    ]));
  });

  // First contact is allowed up to twenty seconds, past the pace spec's fifteen, so the opening order can be read and acted on first.
  it('keeps a decision coming: first contact within twenty seconds and no more than twenty seconds between prompts', () => {
    const g = game('medium');
    const observer = new PaceObserver(g.sim, { world: getScenario(ID)!.map.bounds });
    run(g, reactingPlan(), MAX_SECONDS, () => observer.sample());
    const metrics: PaceMetrics = observer.finish();

    expect(metrics.firstContactSeconds).not.toBeNull();
    expect(metrics.firstContactSeconds!).toBeLessThanOrEqual(20);
    expect(metrics.maxPromptGapSeconds ?? Infinity).toBeLessThanOrEqual(20);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const outcomes = ruleset.hud?.outcomes ?? {};
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) =>
        e.kind === 'declareVictory' || e.kind === 'declareDefeat' || e.kind === 'endMatch' ? [e.reason ?? t.id] : [],
      ),
    );

    expect(endings.length).toBeGreaterThan(0);
    for (const reason of endings) {
      const banner = hudViewModel({
        timeRemaining: 0,
        sides: [],
        localTeam: 'A',
        result: { winner: reason === 'broken' ? 'A' : 'B', reason },
        disconnected: false,
        overtime: false,
        outcomes,
      }).banner;
      expect(banner?.subtitle, reason).not.toBe('Match complete');
    }
  });
});


it('playtest 4 calls for an outside sally as soon as a ram reaches a gate', () => {
  const g = game('medium');
  g.step();
  let observed = false;
  run(g, game => shelterTownsfolk(game.sim), 85, sim => {
    if (!rams(sim).some(r => dist(r.pos, at('north-gate-foot')) < 3.5)) return;
    observed = true;
    expect(line(sim)).toMatch(/stop the ram/i);
    expect(line(sim)).toMatch(/outside/i);
  });
  expect(observed).toBe(true);
});


it('playtest 4 delivers castle reinforcements inside the map holding for their first order', () => {
  const scenario = getScenario('castle')!;
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const initial = new Set(sim.dots.filter(d => d.side === 'A').map(d => d.id));
  // The militia come out of the town at 30 s and are all on the ground by 37 s; the townsfolk are kept in the keep so the raiders cannot end the game first.
  for (let t = 0; t < 37 * 60; t++) {
    shelterTownsfolk(sim);
    sim.step(1 / 60);
  }
  const fresh = sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian' && !initial.has(d.id));
  expect(fresh.length).toBeGreaterThan(0);
  const positions = fresh.map(d => ({ ...d.pos }));
  for (let tick = 0; tick < 20; tick++) sim.step(1 / 60);
  fresh.forEach((dot, i) => expect(Math.hypot(dot.pos.x - positions[i]!.x, dot.pos.y - positions[i]!.y)).toBeLessThan(2));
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

describe('castle dialogue', () => {
  it('opens with a pausing spoken order from the cast that rings the first place to go', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('castle')!, 1, 'medium'));
    sim.step(1 / 60);
    const [opening] = sim.getDialogue();
    expect(opening).toMatchObject({ order: true, pause: true, target: { regionId: 'keep-hall' } });
    expect(opening!.lines[0]!.speaker).toBe('brand');
  });
});

/** The walls the sappers mine and the third of the garrison that answers for each, by the name the line gives it. */
const WALL_GATE: Record<string, Gate> = { 'north-west': 'north', 'south-east': 'east' };
/** Inside the curtain wall: between the four gates. */
const inside = (p: Vec2): boolean => p.x > at('west-gate').x && p.x < at('east-gate').x && p.y > at('north-gate').y && p.y < at('south-gate').y;
const lastOrder = (sim: Simulation) => sim.getDialogue().filter((e) => e.order).at(-1);
const ringOf = (sim: Simulation): Vec2 | null => {
  const target = lastOrder(sim)?.target;
  return target !== null && target !== undefined && 'regionId' in target ? at(target.regionId) : null;
};

/**
 * A newcomer who plays only from what the screen tells them: they act on the objective line when
 * it changes and on the latest order's ring, 4–8 s after each (reading, then finding the place),
 * with one order per instruction and a few units of aim error. They never look for enemies the
 * line has not named, and they ignore the archers' mark.
 */
function cueFollower(seed = 1, ignore?: RegExp): (g: Game, tick: number) => void {
  let rng = seed * 7919;
  const rand = (): number => (rng = (rng * 16807) % 2147483647) / 2147483647;
  const aim = (p: Vec2): Vec2 => ({ x: p.x + (rand() - 0.5) * 8, y: p.y + (rand() - 0.5) * 8 });
  let groups: Map<number, Gate> | null = null;
  let seen = '';
  let heard = 0;
  let pending: { at: number; act: (g: Game) => void }[] = [];
  const third = (sim: Simulation, gate: Gate): Dot[] => ours(sim).filter((d) => groups!.get(d.id) === gate);
  const reserve = (sim: Simulation): Dot[] => ours(sim).filter((d) => !groups!.has(d.id));
  /** The third that answers for a gate, with the reserve sent along (as its own order) once that third is down to a handful. */
  const answer = (g: Game, gate: Gate, to: Vec2): void => {
    out(g, third(g.sim, gate), gate, to);
    if (third(g.sim, gate).length < 6) out(g, reserve(g.sim), gate, to);
  };
  /** Out by the gate's postern, or straight there when already outside. */
  const out = (g: Game, men: Dot[], gate: Gate, to: Vec2): void => g.order(men, inside(centre(men.length > 0 ? men : [{ pos: to } as Dot])) ? [at(`${gate}-postern`), aim(to)] : [aim(to)]);
  const home = (g: Game, men: Dot[], gate: Gate): void => g.order(men, inside(centre(men.length > 0 ? men : [{ pos: at('keep-hall') } as Dot])) ? [at(`${gate}-yard`)] : [at(`${gate}-postern`), at(`${gate}-yard`)]);
  return (g, tick) => {
    const { sim } = g;
    groups ??= thirds(sim);
    const now = sim.getElapsed();
    const due = pending.filter((p) => p.at <= now);
    pending = pending.filter((p) => p.at > now);
    for (const p of due) p.act(g);
    if (tick % 6 !== 0) return;
    const later = (act: (g: Game) => void): void => { pending.push({ at: now + 4 + rand() * 4, act }); };
    // A new order box handing over a company: send the reserve to its ring.
    const said = sim.getDialogue(heard);
    heard += said.length;
    for (const e of said) {
      const target = e.target;
      if (e.order && target !== null && 'regionId' in target && e.lines.some((l) => /ready for orders/i.test(l.text)) && !/militia/i.test(e.lines.map((l) => l.text).join(' '))) {
        later((g) => g.order(reserve(g.sim), [aim(at(target.regionId))]));
      }
      const sent = /the (?:(north|east|south) gate breaks soon|(north-west|south-east) wall falls soon)/i.exec(e.lines.map((l) => l.text).join(' '));
      if (e.order && sent !== null) {
        const gate = (sent[1] ?? WALL_GATE[sent[2]!]) as Gate;
        const to = sent[1] !== undefined ? at(`${gate}-gate-foot`) : target !== null && 'regionId' in target ? at(target.regionId) : at(`${gate}-gate-foot`);
        later((g) => out(g, reserve(g.sim), gate, to));
      }
    }
    const text = line(sim);
    if (text === seen) return;
    seen = text;
    if (ignore?.test(text) === true) return;
    let m: RegExpExecArray | null;
    if (/into the keep before the gates shut/i.test(text)) later((g) => { for (const gate of GATES) g.order(third(g.sim, gate), [aim(at(`${gate}-road-head`))]); });
    else if (/militia join/i.test(text)) later((g) => g.order(reserve(g.sim), [aim(at('east-road-head'))]));
    else if (/gates are shut/i.test(text)) later((g) => { for (const gate of GATES) home(g, third(g.sim, gate), gate); home(g, reserve(g.sim), 'east'); });
    else if ((m = /stop the ram outside the (north|east|south) gate/i.exec(text)) !== null) {
      const gate = m[1] as Gate;
      later((g) => { out(g, third(g.sim, gate), gate, at(`${gate}-gate-foot`)); out(g, reserve(g.sim), gate, at(`${gate}-gate-foot`)); });
    } else if ((m = /the (north|east|south) gate held/i.exec(text)) !== null) {
      const gate = m[1] as Gate;
      later((g) => home(g, third(g.sim, gate), gate));
    } else if ((m = /stop the sappers at the (north-west|south-east) wall/i.exec(text)) !== null) {
      const gate = WALL_GATE[m[1]!]!;
      later((g) => { const marked = ringOf(g.sim); if (marked !== null) answer(g, gate, marked); });
    } else if ((m = /the (north-west|south-east) wall held/i.exec(text)) !== null) {
      const gate = WALL_GATE[m[1]!]!;
      later((g) => home(g, third(g.sim, gate), gate));
    }
  };
}

describe('Kingsgate from the visible cues (playtest 5 focused)', { timeout: 480_000 }, () => {
  it('gives a newcomer time to read the opening order: nobody moving loses no townsfolk in the first twenty seconds on medium', () => {
    const g = game('medium');
    run(g, () => {}, 20);

    expect(g.sim.getLostCount('A', 'civilian')).toBe(0);
    expect(g.sim.getMatchResult()).toBeNull();
  });

  it('lets sorties sent up the roads on the opening order, after a reading pause, save the townsfolk on medium', () => {
    const sortie = game('medium');
    run(sortie, cueFollower(), 56);
    const idle = game('medium');
    run(idle, () => {}, 56);

    expect(sortie.sim.getMatchResult()).toBeNull();
    expect(sortie.sim.getLostCount('A', 'civilian')).toBeLessThanOrEqual(3);
    expect(idle.sim.getLostCount('A', 'civilian')).toBeGreaterThan(sortie.sim.getLostCount('A', 'civilian') + 2);
  });

  it('rings the sappers at the wall they mine, once they are there', () => {
    const g = game('easy');
    const rung: string[] = [];
    // A newcomer whose game runs past both sappers' arrival on main and on the pathing rework (seed 1's
    // newcomer is breached first since the rework; seeds 2 and 4 hear both calls on both).
    run(g, cueFollower(2), 170, (sim) => {
      const m = /stop the sappers at the (north-west|south-east) wall/i.exec(line(sim));
      if (m === null || rung.includes(m[1]!)) return;
      const order = lastOrder(sim)!;
      const ring = ringOf(sim);
      expect(order.lines.map((l) => l.text).join(' ')).toMatch(new RegExp(m[1]!, 'i'));
      expect(ring).not.toBeNull();
      const radius = entity((order.target as { regionId: string }).regionId).radius!;
      expect(rams(sim).some((d) => d.hp > 0 && dist(d.pos, ring!) <= radius)).toBe(true);
      rung.push(m[1]!);
    });

    expect(rung).toEqual(['north-west', 'south-east']);
  });

  it('keeps a running ram or sapper countdown on the line until it is answered or runs out', () => {
    const g = game('easy');
    const replaced: string[] = [];
    let counting: string | null = null;
    let countdowns = 0;
    run(g, (game) => shelterTownsfolk(game.sim), MAX_SECONDS, (sim) => {
      const text = line(sim);
      const countdown = counters(sim).some((c) => c.label === 'gate breaks' || c.label === 'wall falls');
      if (countdown && text !== counting) countdowns++;
      if (counting !== null && text !== counting && !countdown && !/held|has fallen|is down/i.test(text) && sim.getMatchResult() === null) replaced.push(`${sim.getElapsed().toFixed(1)}s: "${counting}" -> "${text}"`);
      counting = countdown ? text : null;
    });

    expect(countdowns).toBeGreaterThanOrEqual(3);
    expect(replaced).toEqual([]);
  });

  it('names every ram battering a gate above the field while it batters, even when the line names another', () => {
    const g = game('easy');
    const fallen = new Set<Gate>();
    const unnamed: string[] = [];
    const inFoot = new Map<Gate, number>();
    let seen = 0;
    run(g, (game) => shelterTownsfolk(game.sim), 180, (sim) => {
      for (const e of sim.getDialogue()) for (const l of e.lines) {
        const m = /the (north|east|south) gate is down/i.exec(l.text);
        if (m !== null) fallen.add(m[1] as Gate);
      }
      if (sim.getMatchResult() !== null) return;
      const notices = sim.getNotices().map((n) => n.text).join(' | ');
      for (const gate of GATES) {
        const battering = !fallen.has(gate) && rams(sim).some((r) => r.hp > 0 && dist(r.pos, at(`${gate}-gate-foot`)) <= entity(`${gate}-gate-foot`).radius!);
        // The rules see a ram at the gate on the tick after it steps in.
        inFoot.set(gate, battering ? (inFoot.get(gate) ?? 0) + 1 : 0);
        if (inFoot.get(gate)! < 2) continue;
        seen++;
        if (!new RegExp(`${gate} gate`, 'i').test(notices) && !new RegExp(`${gate} gate`, 'i').test(line(sim))) unnamed.push(`${sim.getElapsed().toFixed(1)}s ${gate}`);
      }
    });

    expect(seen).toBeGreaterThan(0);
    expect(unnamed.slice(0, 5)).toEqual([]);
  });

  it('brings the King\'s host inside the walls under orders before the last rams reach the gates, and sends those rams one gate at a time', () => {
    const g = game('easy');
    let throwAt: number | null = null;
    let hostAt: number | null = null;
    let hostRing: Vec2 | null = null;
    let hostToSappers = false;
    const ramsAt: number[] = [];
    const arrived = new Set<number>();
    run(g, cueFollower(), MAX_SECONDS, (sim) => {
      if (throwAt === null && sim.getDialogue().some((e) => e.lines.some((l) => l.speaker === 'ruhn' && /every camp.*walls/i.test(l.text)))) {
        throwAt = sim.getElapsed();
        for (const ram of rams(sim)) arrived.add(ram.id);
      }
      const host = sim.getDialogue().find((e) => e.order && e.lines.some((l) => /King's host/i.test(l.text)));
      if (host !== undefined && hostAt === null) {
        hostAt = sim.getElapsed();
        hostRing = host.target !== null && 'regionId' in host.target ? at(host.target.regionId) : null;
        hostToSappers = host.lines.some((l) => /sappers/i.test(l.text));
      }
      if (throwAt === null) return;
      for (const ram of rams(sim)) {
        if (arrived.has(ram.id) || !GATES.some((gate) => dist(ram.pos, at(`${gate}-gate-foot`)) <= entity(`${gate}-gate-foot`).radius!)) continue;
        arrived.add(ram.id);
        ramsAt.push(sim.getElapsed());
      }
    });

    expect(hostAt).not.toBeNull();
    expect(hostRing).not.toBeNull();
    // Rung where the host stands, in the bailey, unless the order sends it straight out to sappers (then their ring stays up).
    expect(hostToSappers || inside(hostRing!)).toBe(true);
    expect(ramsAt.length).toBeGreaterThanOrEqual(2);
    expect(hostAt!).toBeLessThan(ramsAt[0]!);
    for (let i = 1; i < ramsAt.length; i++) expect(ramsAt[i]! - ramsAt[i - 1]!).toBeGreaterThanOrEqual(8);
  });

  it('is won on easy by a newcomer who only follows the orders on screen', () => {
    // Half of six noisy newcomers: over ten seeds this newcomer wins 5 on main before the pathing rework
    // and 6 after it, so three seeds swung either way by one game.
    const results = [1, 2, 3, 4, 5, 6].map((seed) => run(game('easy'), cueFollower(seed)));

    expect(results.filter((r) => r?.winner === 'A').length).toBeGreaterThanOrEqual(3);
  }, 300_000);

  it('is still lost on medium by a newcomer who never answers the sappers', () => {
    let wallsDown = 0;
    const result = run(game('medium'), cueFollower(4, /stop the sappers at/i), MAX_SECONDS, (sim) => {
      if (/wall is down/i.test(line(sim))) wallsDown = Math.max(wallsDown, breaches(sim) ?? 0);
    });

    expect(result).toEqual({ winner: 'B', reason: 'breached' });
    expect(wallsDown).toBeGreaterThanOrEqual(1);
  });
});

describe('castle: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('castle', { overrun: /last defender/i, goal: /reach the keep.*hold until.*attack breaks/i, townsfolkLost: /7 die/i, shutOut: /anyone.*outside.*gates shut/i, breached: /breach 3 times.*fall/i }));
  it('never talks about controls', () => expectNoControlWords('castle'));
});
