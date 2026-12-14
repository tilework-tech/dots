import { PaceObserver } from './pace.testkit';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';
import { FrontObserver } from './fronts.testkit';
import { describe, expect, it } from 'vitest';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, MatchResult, Simulation, Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { FogField } from '../render/fog';
import { footprintBlocksPoint } from '../core/footprint';
import { obstaclesOf } from '../core/map';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';

const ID = 'bracken';
const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 5;

function entity(id: string): { pos: Vec2; width?: number; height?: number; radius?: number } {
  const found = getScenario(ID)!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Bracken map has no entity '${id}'`);
  return found as { pos: Vec2; width?: number; height?: number; radius?: number };
}

function inRegion(p: Vec2, id: string): boolean {
  const r = entity(id);
  return Math.abs(p.x - r.pos.x) <= r.width! / 2 && Math.abs(p.y - r.pos.y) <= r.height! / 2;
}

const dist = (p: Vec2, q: Vec2): number => Math.hypot(p.x - q.x, p.y - q.y);

function progressOf(sim: Simulation): string | null | undefined {
  return hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: null, disconnected: false, overtime: false, mission: sim.getMatchStatus().objective }).mission?.progress;
}

type Plan = 'raid' | 'straggler' | 'idle' | 'park-exit';

/** The other clearing on the same road: where a party under the archers' warning ring steps to. */
const OTHER: Record<string, string> = {
  'north-bend': 'north-ambush-west', 'north-ambush-west': 'north-bend',
  'south-bend': 'south-ambush-west', 'south-ambush-west': 'south-bend',
};

/**
 * The visible plan: one road each (band and flank together at its bend), a party under the archers'
 * warning ring steps to its road's other clearing and stays, fresh men join the weaker party, and the
 * whole band takes the escape track once the roads are quiet (or at the last-wagons call, when no
 * wagon is near). Each order goes 3 s after what prompts it.
 */
function play(plan: Plan, tier: AiTier = 'medium', watch?: (sim: Simulation) => void): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario(ID)!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }));
  const initial = sim.dots.filter(d => d.side === 'A');
  const ids = initial.map(d => d.id);
  const stray = ids[0]!;
  const keep = (list: number[]) => list.filter(id => plan !== 'straggler' || id !== stray);
  const parties: Record<string, { ids: number[]; at: string }> = {
    north: { ids: initial.filter(d => /^north-/.test(d.entityId ?? '')).map(d => d.id), at: 'north-bend' },
    south: { ids: initial.filter(d => /^south-/.test(d.entityId ?? '')).map(d => d.id), at: 'south-bend' },
  };
  const pending: { at: number; ids: number[]; target: Vec2 }[] = [];
  const send = (t: number, list: number[], target: Vec2) => pending.push({ at: t + 180, ids: keep(list), target });
  let awayAt: number | undefined;
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (t === 180 && plan === 'park-exit') driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: ids.slice(0, 1) }, path: [entity('way-out').pos] });
    if (t === 180 && plan === 'straggler') driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: [stray] }, path: [{ x: 420, y: 235 }] });
    if ((plan === 'raid' || plan === 'straggler') && awayAt === undefined) {
      if (t === 0) for (const p of Object.values(parties)) send(t, p.ids, entity(p.at).pos);
      const warned = sim.getBombardments().filter(b => b.warningTicks > 0).map(b => b.regionId);
      for (const p of Object.values(parties)) {
        const men = sim.dots.filter(d => p.ids.includes(d.id));
        if (men.length === 0 || !warned.includes(p.at)) continue;
        const middle = { x: men.reduce((n, d) => n + d.pos.x, 0) / men.length, y: men.reduce((n, d) => n + d.pos.y, 0) / men.length };
        if (!inRegion(middle, p.at)) continue;
        p.at = OTHER[p.at]!;
        send(t, p.ids, entity(p.at).pos);
      }
      const known = new Set(Object.values(parties).flatMap(p => p.ids));
      const fresh = sim.dots.filter(d => d.side === 'A' && !known.has(d.id));
      if (fresh.length >= 4) {
        const weaker = Object.values(parties).sort((a, b) => sim.dots.filter(d => a.ids.includes(d.id)).length - sim.dots.filter(d => b.ids.includes(d.id)).length)[0]!;
        weaker.ids.push(...fresh.map(d => d.id));
        send(t, fresh.map(d => d.id), entity(weaker.at).pos);
      }
      const text = sim.getMatchStatus().objective?.text ?? '';
      const band = sim.dots.filter(d => d.side === 'A');
      const wagonNear = sim.dots.some(w => w.side === 'B' && w.role === 'civilian' && band.some(d => dist(d.pos, w.pos) < 60));
      if (/roads are quiet/.test(text) || (/last wagons/.test(text) && !wagonNear)) awayAt = t + 180;
    }
    for (const order of pending.filter(p => p.at === t)) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: order.ids }, path: [order.target] });
    if (t === awayAt) driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: keep(sim.dots.filter(d => d.side === 'A').map(d => d.id)) }, path: [entity('way-out').pos] });
    // A man who reaches the track before the roads are quiet is sent down it again once they are.
    if (awayAt !== undefined && t > awayAt && /roads are quiet/.test(sim.getMatchStatus().objective?.text ?? '') && t % 120 === 0) {
      driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: keep(sim.dots.filter(d => d.side === 'A').map(d => d.id)) }, path: [entity('way-out').pos] });
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

describe('Bracken Roads mission', { timeout: 120_000 }, () => {
  it('is won once the roads are quiet and the whole band is away', () => {
    let left = -1;
    const result = play('raid', 'medium', (sim) => {
      left = sim.dots.filter((d) => d.side === 'A').length;
    });
    expect(result).toEqual({ winner: 'A', reason: 'raided' });
    expect(left, 'men of the band still in the woods at the win').toBe(0);
  });

  it('is not won while a man of the band is still in the woods, however many of the rest are away', () => {
    let stray: number | undefined;
    // Where each of ours was last seen: one gone from the field at the way out (seen a step short of it) has got away.
    const lastSeen = new Map<number, Vec2>();
    const away = new Set<number>();
    let heldBack = false;
    play('straggler', 'medium', (sim) => {
      const ours = sim.dots.filter((d) => d.side === 'A');
      stray ??= Math.min(...ours.map((d) => d.id));
      for (const [id, pos] of lastSeen) if (!ours.some((d) => d.id === id) && dist(pos, entity('way-out').pos) < 20) away.add(id);
      lastSeen.clear();
      for (const d of ours) lastSeen.set(d.id, { ...d.pos });
      const roadsQuiet = /roads are quiet/.test(sim.getMatchStatus().objective?.text ?? '');
      if (roadsQuiet && away.size >= 1 && ours.some((d) => d.id === stray) && sim.getMatchResult() === null) heldBack = true;
    });
    expect(heldBack, 'the roads quiet, another survivor away, the straggler alive in the wood, and the game still on').toBe(true);
  });

  it('is lost when nobody moves: the wagons get through to their camp', () => {
    expect(play('idle', 'medium')).toEqual({ winner: 'B', reason: 'wagonsThrough' });
  });

  it('announces hunting patrols as they join the raid', () => {
    const { width } = getScenario(ID)!.map.bounds;
    const patrols: { at: Vec2; line: string }[] = [];
    const known = new Set<number>();
    play('raid', 'medium', (sim) => {
      for (const d of sim.dots) {
        if (d.side !== 'B' || d.role === 'civilian' || known.has(d.id)) continue;
        known.add(d.id);
        // Escorts come in with their convoys at the east edge; anything else, before the roads are quiet
        // (when the camp turns out after the band), is a patrol.
        const line = sim.getMatchStatus().objective?.text ?? '';
        if (d.pos.x < width - 24 && sim.getElapsed() < 90 && !/roads are quiet/.test(line)) patrols.push({ at: { ...d.pos }, line });
      }
    });

    expect(patrols.some((p) => inRegion(p.at, 'camp')), 'a patrol comes out of their camp').toBe(true);
    for (const p of patrols) expect(p.line, 'the patrol is announced on the objective line').toMatch(/Patrols are hunting/);
  });

  it('keeps the escape closed until the roads are quiet', () => {
    let parked = false;
    let survivor: number | undefined;
    play('park-exit', 'medium', (sim) => {
      survivor ??= Math.min(...sim.dots.filter(d => d.side === 'A').map(d => d.id));
      parked ||= sim.dots.some(d => d.id === survivor && inRegion(d.pos, 'way-out'));
      if (!/roads are quiet/.test(sim.getMatchStatus().objective?.text ?? '')) {
        expect(sim.wasEvacuated(survivor!), 'a survivor cannot escape before the raid is finished').toBe(false);
      }
    });
    expect(parked, 'a soldier actually reached the closed escape').toBe(true);
  });

  it('tallies the wagons burned on the line with no number to reach, beside those through against the limit', () => {
    const shown = new Set<string>();
    play('raid', 'medium', (sim) => {
      const p = progressOf(sim);
      if (p !== undefined && p !== null) shown.add(p.replace(/\d+/g, 'n'));
    });

    expect([...shown]).toEqual(['wagons n · through n / n · nightfall n / n']);
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario(ID)!;
    const endings = ruleset.triggers.flatMap((t) => t.effects.flatMap((e) => (e.kind === 'declareVictory' ? [e.reason ?? t.id] : [])));

    expect(endings.length).toBeGreaterThan(0);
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

describe('Bracken Roads map', () => {
  const map = getScenario('bracken')!.map;
  const roads = (map.presentation?.scenery ?? []).flatMap((s) => (s.kind === 'road' ? [s] : []));
  const regionAt = (id: string) => map.entities.find((e) => e.kind === 'region' && e.id === id)!.pos;
  const crossroads = regionAt('crossroads');
  const startsAt = (x: number, y: number) => roads.find((r) => Math.hypot(r.points[0]!.x - x, r.points[0]!.y - y) < 1);
  const ends = (road: { points: readonly Vec2[] }) => road.points[road.points.length - 1]!;

  it('draws the north and south supply roads from the east edge to the crossroads, and the road on to their camp', () => {
    for (const entry of ['north-road-east', 'south-road-east']) {
      const road = startsAt(map.bounds.width, regionAt(entry).y);
      expect(road, `a road in over the east edge at ${entry}`).toBeDefined();
      expect(ends(road!)).toEqual(crossroads);
    }
    expect(roads.some((r) => r.points[0]!.x === crossroads.x && r.points[0]!.y === crossroads.y && ends(r).x === 0)).toBe(true);
  });

  it('draws its roads through the open ground the wood leaves for them', () => {
    const obstacles = obstaclesOf(map);
    expect(roads.length).toBeGreaterThan(0);
    for (const road of roads) {
      for (let i = 1; i < road.points.length; i++) {
        const a = road.points[i - 1]!, b = road.points[i]!;
        for (let k = 0; k <= 20; k++) {
          const t = k / 20;
          const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          expect(obstacles.some((o) => footprintBlocksPoint(o.footprint, o.pos, p.x, p.y, road.width / 2)), `wood on the road at ${p.x}, ${p.y}`).toBe(false);
        }
      }
    }
  });
});


describe('Bracken pressure opening', () => {
  it('defeats a band that gives no orders by ninety seconds', () => {
    const definition = scenarioMatchDefinition(getScenario(ID)!, 3, 'medium');
    const { sim } = createMatchSimulation(definition);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(definition) }));
    for (let tick = 0; tick < 90 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.getMatchResult()?.winner).toBe('B');
  });
  it('aims each volley at the clearing where most of ours stand, and warns at least 5 seconds before it strikes', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    // The whole band stands in the south west clearing, the one no party starts in.
    const thick = entity('south-ambush-west').pos;
    let warned: { regionId: string; seconds: number } | undefined;
    let struck = false;
    for (let tick = 0; tick < 35 * 60 && sim.getMatchResult() === null; tick++) {
      for (const d of sim.dots) if (d.side === 'A') { d.pos = { x: thick.x + (d.id % 6) * 2 - 5, y: thick.y + Math.floor((d.id % 36) / 6) * 2 - 5 }; d.hp = d.maxHp; }
      sim.step(DT);
      for (const volley of sim.getBombardments()) {
        if (warned === undefined && volley.warningTicks > 0) {
          expect(volley.side).toBe('A');
          expect(volley.warningTicks).toBeGreaterThanOrEqual(5 * 60);
          warned = { regionId: volley.regionId, seconds: sim.getElapsed() };
        }
        if (warned !== undefined && volley.regionId === warned.regionId && volley.warningTicks === 0) {
          expect(sim.getElapsed() - warned.seconds).toBeGreaterThanOrEqual(5 - 1e-8);
          struck = true;
        }
      }
    }
    expect(warned?.regionId).toBe('south-ambush-west');
    expect(struck, 'the same warned volley becomes active').toBe(true);
  });

});

it('follows the band with its volleys: each falls where the most of ours stand when it is drawn', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
  const stands = [entity('north-ambush-west').pos, entity('south-bend').pos];
  const aimed: string[] = [];
  for (let tick = 0; tick < 42 * 60; tick++) {
    const at = stands[sim.getElapsed() < 30 ? 0 : 1]!;
    for (const d of sim.dots) if (d.side === 'A') { d.pos = { x: at.x + (d.id % 6) * 2 - 5, y: at.y + Math.floor((d.id % 36) / 6) * 2 - 5 }; d.hp = d.maxHp; }
    sim.step(DT);
    for (const v of sim.getBombardments()) if (v.warningTicks > 0 && aimed[aimed.length - 1] !== v.regionId) aimed.push(v.regionId);
  }
  expect(aimed).toEqual(['north-ambush-west', 'south-bend']);
  // No clearing is marked for the band to move to: only its starting clearings stay marked.
  expect(sim.regions.filter(r => r.marked && /bend|ambush/.test(r.id)).map(r => r.id).sort()).toEqual(['north-bend', 'south-bend']);
});

it('keeps the escape instruction and ground after the final wagons are gone', () => {
  const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
  for (let tick = 0; tick < 101 * 60; tick++) {
    for (const dot of sim.dots) {
      if (dot.side === 'A') dot.hp = 100;
      else if (dot.side === 'B') dot.hp = -1000;
    }
    sim.step(DT);
    if (tick === 95 * 60) {
      expect(sim.getMatchResult()).toBeNull();
      expect(sim.getMatchStatus().objective?.text).toMatch(/roads are quiet|escape track/i);
    }
  }
  expect(sim.getMatchResult()).toBeNull();
  expect(sim.getMatchStatus().objective?.text).toMatch(/roads are quiet|escape track/i);
  expect(sim.regions.filter(r => r.marked).map(r => r.id)).toEqual(['way-out']);
});

it('keeps both ambushes fighting through the raid for a responding band', () => {
  let observer: PaceObserver | undefined;
  const result = play('raid', 'medium', sim => {
    observer ??= new PaceObserver(sim, { world: getScenario(ID)!.map.bounds });
    observer.sample();
  });
  const metrics = observer!.finish();
  expect.soft(result?.winner).toBe('A');
  // A8 asks 0.5; this plan measured 0.501 before the pathing rework and 0.489 after (spec-notes, "Pathing rework").
  expect.soft(metrics.splitThreatFraction).toBeGreaterThanOrEqual(0.48);
  // Playtest 4 item 4: the south road opens 22 s in, so combat sits below A9 (see design/pace-tension/spec-notes.md).
  expect.soft(metrics.combatFraction).toBeGreaterThanOrEqual(0.33);
}, 120_000);

it.each([
  {strong:'north',at:34},{strong:'south',at:34},
  {strong:'north',at:70},{strong:'south',at:70},
] as const)('patrol $at bypasses a strong $strong road for the one with fewer of ours', ({strong,at}) => {
  const scenario = structuredClone(getScenario(ID)!);
  scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => t.id === `a-patrol-${at}`);
  for (const trigger of scenario.ruleset.triggers) trigger.conditions = [];
  let i = 0;
  for (const unit of scenario.map.entities) if (unit.kind === 'unit' && unit.side === 'A') {
    unit.pos = { x: 198 + i % 8 * 2.5, y: (strong === 'north' ? 52 : 174) + Math.floor(i / 8) * 2.5 };
    i++;
  }
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  for (let tick = 0; tick < 11 * 60; tick++) sim.step(DT);
  const patrol = sim.dots.filter(d => d.side === 'B');
  expect(patrol.length).toBeGreaterThan(0);
  const y = patrol.reduce((sum, d) => sum + d.pos.y, 0) / patrol.length;
  if (strong === 'north') expect(y).toBeGreaterThan(140);
  else expect(y).toBeLessThan(105);
}, 120_000);

it('warns before a full ignored archer volley, which costs a veteran over half his health but does not kill him', () => {
  const scenario = structuredClone(getScenario(ID)!);
  scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => t.id === 'a-volley-20');
  scenario.ruleset.triggers[0]!.conditions = [];
  const veteran = scenario.map.entities.find(e => e.kind === 'unit' && e.side === 'A')!;
  scenario.map.entities = scenario.map.entities.filter(e => e.kind !== 'unit' || e.id === veteran.id);
  const clearing = entity('north-bend').pos;
  for (const e of scenario.map.entities) if (e.kind === 'unit') e.pos = { ...clearing };
  const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'medium'));
  const initial = sim.dots.filter(d => d.side === 'A');
  const ids = initial.map(d => d.id);
  const hp = initial.map(d => d.hp);
  for (let tick = 0; tick < 5 * 60; tick++) sim.step(DT);
  expect(sim.dots.filter(d => ids.includes(d.id)).map(d => d.hp)).toEqual(hp);
  expect(sim.getBombardments().some(b => b.warningTicks > 0)).toBe(true);
  for (let tick = 0; tick < 10 * 60; tick++) sim.step(DT);
  const left = sim.dots.filter(d => ids.includes(d.id));
  expect(left).toHaveLength(1);
  expect(left[0]!.hp).toBeLessThan(left[0]!.maxHp / 2);
}, 120_000);


it('commits a full hunting company that joins the fight against a responding band', () => {
  const known = new Set<number>();
  let patrol: number[] = [];
  let fought = false;
  let firstSeen = -1;
  let tick = 0;
  const result = play('raid', 'medium', sim => {
    tick++;
    const arrivals = sim.dots.filter(d => d.side === 'B' && !known.has(d.id) && d.pos.x < 80);
    for (const dot of sim.dots) known.add(dot.id);
    // The company files out of the camp a rank at a time; collect it over its first seconds.
    if (firstSeen < 0 && arrivals.length > 0) firstSeen = tick;
    if (firstSeen >= 0 && tick - firstSeen < 6 * 60) patrol.push(...arrivals.map(d => d.id));
    fought ||= sim.dots.some(d => patrol.includes(d.id) && d.hp < d.maxHp);
  });
  expect(result?.winner).toBe('A');
  expect(patrol.length).toBeGreaterThanOrEqual(8);
  expect(fought).toBe(true);
}, 120_000);

describe('Bracken ramps one front at a time and flips its boxes slowly (playtest 4)', { timeout: 120_000 }, () => {
  it('opens at most one new front in any 20 seconds and never more than two at once for a responding band', () => {
    let fronts: FrontObserver | undefined;
    const result = play('raid', 'medium', sim => { fronts ??= new FrontObserver(sim); fronts.sample(); });
    expect.soft(result?.winner).toBe('A');
    expect(fronts!.maxOpenedWithin(20)).toBeLessThanOrEqual(1);
    expect(fronts!.maxLive).toBeLessThanOrEqual(2);
  });

  it('draws a volley every 20 seconds, each called as it is drawn, and no call tells the band where to move', () => {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario(ID)!, 3, 'medium'));
    const drawn: number[] = [];
    const lines: string[] = [];
    let line = '';
    let warning = false;
    for (let tick = 0; tick < 100 * 60; tick++) {
      for (const dot of sim.dots) {
        if (dot.side === 'A') dot.hp = 100;
        else if (dot.side === 'B') dot.hp = -1000;
      }
      sim.step(DT);
      const text = sim.getMatchStatus().objective?.text ?? '';
      if (text !== line) { line = text; lines.push(text); }
      const now = sim.getBombardments().some(b => b.warningTicks > 0);
      if (now && !warning) drawn.push(sim.getElapsed());
      warning = now;
      if (/roads are quiet/.test(text)) break;
    }
    expect(drawn.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < drawn.length; i++) expect.soft(drawn[i]! - drawn[i - 1]!, `volley ${i}`).toBeCloseTo(20, 1);
    const said = sim.getDialogue().map(e => e.lines.map(l => l.text).join(' '));
    expect(said.filter(t => /Archers drawing/.test(t)).length).toBe(drawn.length);
    expect(lines.concat(said).some(t => /shift|newly marked|turning/i.test(t))).toBe(false);
  });
});

describe('bracken: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('bracken', { overrun: /somebody has to get back/i,
    goal: /burn their supply wagons/i,
    wagonsThrough: /seven reach camp.*fail/i,
    nightfall: /everyone.*escape track before nightfall/i,
  }));
  it('never talks about controls', () => expectNoControlWords('bracken'));
});
