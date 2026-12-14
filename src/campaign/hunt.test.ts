import { describe, expect, it } from 'vitest';
import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import type { AiTier, Dot, MatchResult, Simulation, Vec2 } from '../core';
import { areaGrab, companyOf } from '../input/hit-unit';
import { applyMoveOrder, grabbable } from '../input/order';
import { LockstepSession } from '../net/lockstep';
import { FogField } from '../render/fog';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { PaceObserver } from './pace.testkit';
import { FrontObserver } from './fronts.testkit';
import { lossReasons } from './spoken-goals.testkit';

const DT = 1 / 60;
const scenario = getScenario('hunt')!;
const point = (id: string): Vec2 => ({ ...scenario.map.entities.find(e => e.id === id && 'pos' in e)!.pos });
const markers = (sim: Simulation): string[] => sim.regions.filter(r => r.marked).map(r => r.id).sort();
const hunters = (sim: Simulation): Dot[] => sim.dots.filter(d => d.entityId?.startsWith('hunter-'));
const escort = (sim: Simulation): Dot[] => sim.dots.filter(d => d.entityId?.startsWith('hunter-') || (d.role === 'civilian' && d.side === 'A'));
const garrison = (sim: Simulation): Dot[] => sim.dots.filter(d => d.side === 'A' && d.entityId?.startsWith('garrison-') && d.guard === undefined);
const scouts = (sim: Simulation): Dot[] => sim.dots.filter(d => d.entityId?.startsWith('scout-'));
const tam = (sim: Simulation): Dot => sim.dots.find(d => d.entityId === 'tam')!;
function send(sim: Simulation, dots: Dot[], target: Vec2): void {
  applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'ids', ids: dots.map(d => d.id) }, path: [target] }, sim.navGrid);
}
function advance(sim: Simulation, seconds: number, until: () => boolean = () => false): void {
  for (let tick = 0; tick < seconds * 60 && !until() && sim.getMatchResult() === null; tick++) sim.step(DT);
}
function create(tier: AiTier = 'easy'): Simulation {
  return createMatchSimulation(scenarioMatchDefinition(scenario, 3, tier)).sim;
}
function reveal(sim: Simulation): void {
  sim.step(DT);
  for (const scout of scouts(sim)) scout.hp = -1000;
  sim.step(DT);
  const reporters = sim.dots.filter(d => d.side === 'A' && d.role === 'civilian');
  for (const reporter of reporters) reporter.pos = point('lookout');
  for (const hunter of hunters(sim).slice(0, 2)) hunter.pos = point('lookout');
  send(sim, [...reporters, ...hunters(sim).slice(0, 2)], point('lookout'));
  sim.step(DT);
  advance(sim, 9);
}

/** Coarse current-cue orders, used for complete warning and refusal-to-retreat games. */
function playMission(tier: AiTier, warningDelay = 3, charge = false, watch?: (sim: Simulation) => void, commandGarrison = true): MatchResult | null {
  const definition = scenarioMatchDefinition(scenario, 3, tier);
  const { sim } = createMatchSimulation(definition);
  const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(definition) }));
  const order = (dots: Dot[], path: Vec2[]): void => driver.queueOrder({ owner: 'A', selection: { kind: 'ids', ids: dots.map(d => d.id) }, path });
  let line = '', homeAt = Infinity, homeSent = false;
  let garrisonSent = false;
  for (let tick = 0; tick < 240 * 60 && sim.getMatchResult() === null; tick++) {
    const current = sim.getMatchStatus().objective?.text ?? '';
    if (current !== line) {
      line = current;
      if (/^Hold on the hunters by Tam/i.test(line)) order(hunters(sim).slice(3), [point('mark-east')]);
      else if (/other hunters/.test(line)) order(hunters(sim).slice(0, 3), [point('mark-west')]);
      else if (/onto the scouts/.test(line)) {
        order(hunters(sim).slice(0, 3), [{ ...scouts(sim)[0]!.pos }]);
        order(hunters(sim).slice(3), [{ ...scouts(sim)[1]!.pos }]);
      } else if (/marked lookout/.test(line)) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [point('lookout')] });
      else if (/Brand at the outpost/.test(line)) homeAt = tick + warningDelay * 60;
    }
    if (commandGarrison && garrison(sim).length && !garrisonSent) {
      garrisonSent = true;
      order(garrison(sim), [point('outpost-screen')]);
    }
    if (tick >= homeAt && !homeSent) {
      homeSent = true;
      order(escort(sim), charge ? [point('road-cut')] : [point('north-ford'), point('outpost')]);
    }
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

describe('The Hunt', { timeout: 120_000 }, () => {
  it('names the rings by what they look like: the small one below the hunters, then the new one on the left', () => {
    const sim = create();
    sim.step(DT);
    const said = () => sim.getDialogue().filter(e => e.order).map(e => e.lines.map(l => l.text).join(' '));
    expect(said()[0]).toMatch(/blue ring below/);
    expect(point('mark-east').y).toBeGreaterThan(Math.max(...hunters(sim).slice(3).map(d => d.pos.y)));
    send(sim, hunters(sim).slice(3), point('mark-east'));
    advance(sim, 30, () => said().length >= 2);
    expect(said()[1]).toMatch(/new ring on the left/);
    expect(point('mark-west').x).toBeLessThan(point('mark-east').x);
  });

  it('asks for the hunters still outside the ring whichever group the player moved first', () => {
    const sim = create();
    sim.step(DT);
    const line = () => sim.getMatchStatus().objective?.text ?? '';
    send(sim, hunters(sim).slice(0, 3), point('mark-east'));
    advance(sim, 30, () => sim.getDialogue().filter(e => e.order).length >= 2);
    expect(line()).toMatch(/other hunters/);
    expect(line()).not.toMatch(/bottom left|by Tam/);
    send(sim, hunters(sim).slice(3), point('mark-west'));
    advance(sim, 30, () => sim.getDialogue().filter(e => e.order).length >= 3);
    expect(line()).toMatch(/onto the scouts/);
  });

  it('talks the player through hold-and-drag, a split, a two-sided attack and a group move, one paused order per step', () => {
    const sim = create();
    sim.step(DT);
    const orders = () => sim.getDialogue().filter(e => e.order);
    const line = () => sim.getMatchStatus().objective?.text ?? '';
    const until = (n: number) => advance(sim, 30, () => orders().length >= n);
    expect(markers(sim)).toEqual(['mark-east']);
    expect(orders()).toHaveLength(1);
    expect(orders()[0]!.target).toEqual({ regionId: 'mark-east' });
    expect(line()).toMatch(/hunters by Tam.*blue ring/);

    send(sim, hunters(sim).slice(3), point('mark-east'));
    until(2);
    expect(line()).toMatch(/other hunters/);
    expect(markers(sim)).toEqual(['mark-east', 'mark-west']);
    expect(orders()[1]!.target).toEqual({ regionId: 'mark-west' });

    send(sim, hunters(sim).slice(0, 3), point('mark-west'));
    until(3);
    expect(line()).toMatch(/onto the scouts/);
    expect(orders()[2]!.target).toEqual({ regionId: 'patrol' });
    expect(markers(sim)).toEqual([]);
    expect(scouts(sim)).toHaveLength(2);
    expect(hunters(sim).every(d => d.hp === d.maxHp)).toBe(true);

    send(sim, hunters(sim).slice(0, 3), { ...scouts(sim)[0]!.pos });
    send(sim, hunters(sim).slice(3), { ...scouts(sim)[1]!.pos });
    advance(sim, 15, () => markers(sim).includes('lookout'));
    expect(markers(sim)).toEqual(['lookout']);
    expect(orders()).toHaveLength(4);
    expect(orders()[3]!.target).toEqual({ entityId: 'tam' });
    expect(orders().every(o => o.pause)).toBe(true);
    expect(line()).toMatch(/Keep two hunters by Tam.*Double-tap.*marked lookout/);
  });

  it('keeps Brand\u2019s garrison dug in at its posts until the couriers reach the lookout, so moving everyone to the lookout leaves the outpost manned', () => {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    advance(sim, 20);
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [point('lookout')] }, sim.navGrid);
    advance(sim, 15);
    const posts = sim.dots.filter(d => d.entityId?.startsWith('garrison-'));
    expect(posts).toHaveLength(8);
    expect(posts.every(d => d.pos.x < point('outpost').x + 45)).toBe(true);
  });

  it('moves a party gathered in one ring straight on to the attack, since it can no longer be split', () => {
    const sim = create();
    sim.step(DT);
    send(sim, escort(sim), point('mark-east'));
    advance(sim, 20, () => /everyone onto the scouts/.test(sim.getMatchStatus().objective?.text ?? ''));
    expect(sim.getDialogue().filter(e => e.order).at(-1)!.target).toEqual({ regionId: 'patrol' });
    expect(sim.getMatchStatus().objective?.text).toMatch(/everyone onto the scouts/);
    expect(markers(sim)).toEqual([]);
  });

  it('waits on each lesson with no clock running and no enemy coming', () => {
    const sim = create();
    advance(sim, 90);
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getDialogue().filter(e => e.order)).toHaveLength(1);
    expect(sim.getTimerRun('dark')).toBeLessThanOrEqual(1);
    expect(sim.dots.filter(d => d.side === 'B')).toHaveLength(2);
    expect(hunters(sim).every(d => d.hp === d.maxHp)).toBe(true);
  });

  it('starts nightfall when the scouts fall', () => {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    advance(sim, 10);
    expect(sim.getTimerRun('dark')).toBeGreaterThanOrEqual(9 * 60);
  });

  it('skips the rest of the lessons for a player who goes straight for the scouts', () => {
    const sim = create();
    sim.step(DT);
    send(sim, hunters(sim), { ...scouts(sim)[0]!.pos });
    advance(sim, 20, () => markers(sim).includes('lookout'));
    expect(markers(sim)).toEqual(['lookout']);
    advance(sim, 5);
    expect(sim.getMatchStatus().objective?.text).toMatch(/marked lookout/);
    expect(sim.getDialogue().filter(e => e.order).map(e => e.target)).toEqual([{ regionId: 'mark-east' }, { entityId: 'tam' }]);
  });

  it('tells the player in plain words to take the report home once it is copied', () => {
    const sim = create();
    reveal(sim);
    const last = sim.getDialogue().filter(e => e.order).at(-1)!;
    expect(last.target).toEqual({ regionId: 'outpost' });
    expect(last.lines.map(l => l.speaker)).not.toContain('tam');
    expect(sim.getMatchStatus().objective?.text).toMatch(/Brand at the outpost/);
  });

  it('requires Tam and a hunter to reach the marked lookout before revealing the host', () => {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    sim.step(DT);
    tam(sim).pos = point('lookout');
    send(sim, [tam(sim)], point('lookout'));
    sim.step(DT);
    expect(markers(sim)).toContain('lookout');
    tam(sim).pos = point('mark-east');
    send(sim, [tam(sim)], point('mark-east'));
    hunters(sim)[0]!.pos = point('lookout');
    sim.step(DT);
    expect(markers(sim)).toContain('lookout');
    expect(sim.getMatchStatus().objective?.text).toMatch(/lookout/);
    tam(sim).pos = point('lookout');
    sim.dots.find(d => d.entityId === 'runner')!.pos = point('lookout');
    send(sim, [tam(sim), sim.dots.find(d => d.entityId === 'runner')!, ...hunters(sim).slice(0, 1)], point('lookout'));
    sim.step(DT);
    advance(sim, 9);
    expect(markers(sim)).not.toContain('lookout');
    expect(markers(sim)).toContain('outpost');
    expect(sim.getMatchStatus().objective?.text).toMatch(/Brand at the outpost/);
  });

  it('scatters decorative deer without counting them as the military lesson', () => {
    const sim = create();
    sim.step(DT);
    const deer = sim.dots.filter(d => d.wild);
    for (const scout of scouts(sim)) scout.hp = -1000;
    sim.step(DT);
    advance(sim, 35);
    expect(deer.every(d => !sim.dots.includes(d) && sim.wasEvacuated(d.id))).toBe(true);
    expect(sim.getLostCount('wild')).toBe(0);
  });

  it('brings new military waves on from the border rather than spawning them beside the party', () => {
    const sim = create();
    reveal(sim);
    const original = new Set(sim.dots.map(d => d.id));
    const first = new Map<number, Vec2>();
    for (let tick = 0; tick < 25 * 60 && sim.getMatchResult() === null; tick++) {
      for (const d of sim.dots) if (d.side === 'B' && !original.has(d.id) && !first.has(d.id)) first.set(d.id, { ...d.pos });
      sim.step(DT);
    }
    expect(first.size).toBeGreaterThan(0);
    for (const p of first.values()) expect(Math.min(p.x, p.y, scenario.map.bounds.width - p.x, scenario.map.bounds.height - p.y)).toBeLessThan(30);
  });

  it('makes the garrison freely orderable and stops its automatic march outside the outpost', () => {
    const sim = create();
    reveal(sim);
    advance(sim, 2);
    expect(garrison(sim)).toHaveLength(8);
    expect(garrison(sim).every(d => d.scripted !== true && d.guard === undefined)).toBe(true);
    advance(sim, 4);
    const before = garrison(sim).map(d => ({ id: d.id, x: d.pos.x }));
    expect(before.some(d => d.x > point('outpost').x + 22)).toBe(true);
    send(sim, garrison(sim), point('garrison-road'));
    advance(sim, 3);
    expect(garrison(sim).some(d => d.pos.x > before.find(b => b.id === d.id)!.x + 10)).toBe(true);
  });

  it('requires the report at home even if a garrison man reaches Brand first', () => {
    const sim = create();
    reveal(sim);
    advance(sim, 2);
    const first = garrison(sim)[0]!;
    first.pos = point('outpost');
    send(sim, [first], point('outpost'));
    sim.step(DT);
    expect(sim.getMatchResult()).toBeNull();
    tam(sim).pos = point('outpost');
    send(sim, [tam(sim)], point('outpost'));
    sim.step(DT);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'warned' });
  });

  it('lets a surviving garrison man deliver the report after the hunters fall', () => {
    const sim = create();
    reveal(sim);
    advance(sim, 2);
    for (const hunter of hunters(sim)) hunter.hp = -1000;
    tam(sim).pos = point('outpost');
    send(sim, [tam(sim)], point('outpost'));
    sim.step(DT);
    expect(sim.getMatchResult()).toBeNull();
    send(sim, garrison(sim), point('outpost'));
    advance(sim, 8, () => sim.getMatchResult() !== null);
    expect(sim.getMatchResult()).toEqual({ winner: 'A', reason: 'warned' });
  });

  it.each(['easy', 'medium'] as const)('can deliver the report on %s after a three-second reaction', tier => {
    expect(playMission(tier)).toEqual({ winner: 'A', reason: 'warned' });
  });

  // This bot answers every other order at once; noisy first-timers who linger 25 s lose 10/10
  // (design/dialogue/report.md), this sharper player from 33 s.
  it('loses when the escort lingers instead of responding to the warning', () => {
    // 35 s of lingering: since the escort's walk home by the ford no longer snags on the ford's cover,
    // a 30 s linger is just early enough to get the report home; from 33 s on it is lost.
    expect(playMission('medium', 35, false, undefined, false)?.winner).toBe('B');
  });

  it('loses when the escort charges the host instead of delivering the report', () => {
    expect(playMission('medium', 0, true)?.winner).toBe('B');
  });

  it('keeps every loss limit visible through the lesson, lookout and warning', () => {
    const sim = create();
    const audit = (): void => {
      const objective = sim.getMatchStatus().objective!;
      const counters = [objective.progress, ...(objective.also ?? [])];
      expect(counters.some(c => c?.label === 'reports lost' && c.target === 2)).toBe(true);
      expect(counters.some(c => c?.label === 'enemy at outpost' && c.target === 6)).toBe(true);
      expect(counters.some(c => c?.label === 'dark' && c.target === 105)).toBe(true);
    };
    sim.step(DT); audit();
    for (const scout of scouts(sim)) scout.hp = -1000;
    sim.step(DT); audit();
    tam(sim).pos = point('lookout'); hunters(sim)[0]!.pos = point('lookout');
    sim.step(DT); audit();
  });

  it('loses when the last fighter falls although Tam survives', () => {
    const sim = create();
    sim.step(DT);
    for (const fighter of sim.dots.filter(d => d.side === 'A' && d.role !== 'civilian')) fighter.hp = -1000;
    sim.step(DT);
    expect(tam(sim).hp).toBeGreaterThan(0);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'huntersLost' });
  });

  it('shows the outpost and the current marker through fog before any warning', () => {
    const sim = create();
    sim.step(DT);
    const fog = new FogField({ world: scenario.map.bounds, localTeam: 'A' });
    fog.update(sim.dots, sim.capturePoints, sim.regions);
    expect(fog.stateAtPoint(point('outpost'))).toBe('clear');
    expect(markers(sim)).toEqual(['mark-east']);
    expect(fog.stateAtPoint(point('mark-east'))).toBe('clear');
  });

  it('explains every ending on the result banner', () => {
    const endings = scenario.ruleset.triggers.flatMap(trigger => trigger.effects.filter(effect => effect.kind === 'declareVictory'));
    expect(endings.length).toBeGreaterThan(0);
    for (const ending of endings) {
      const banner = hudViewModel({ timeRemaining: 0, sides: [], localTeam: 'A', result: { winner: ending.side, reason: ending.reason ?? 'ended' },
        disconnected: false, overtime: false, outcomes: scenario.ruleset.hud?.outcomes }).banner;
      expect(banner?.subtitle, ending.reason).toBeTypeOf('string');
      expect(banner!.subtitle.length, ending.reason).toBeGreaterThan(0);
      expect(banner!.subtitle, ending.reason).not.toBe('Match complete');
    }
  });
});


it('keeps sustained combat and two-front pressure while a responding escort delivers the report', () => {
  let observer: PaceObserver | undefined;
  // The scripted lessons wait for the player with no clock or enemy moving, so pace is
  // measured from the order to attack the scouts on.
  const result = playMission('medium', 3, false, sim => {
    if (observer === undefined && sim.getDialogue().filter(e => e.order).length < 3) return;
    observer ??= new PaceObserver(sim, { world: scenario.map.bounds });
    observer.sample();
  });
  const metrics = observer!.finish();
  expect.soft(result?.winner).toBe('A');
  // Playtest 4 item 4: the outpost opens 20 s after the scouts' fight, so combat sits below A9 (see design/pace-tension/spec-notes.md).
  expect.soft(metrics.combatFraction).toBeGreaterThanOrEqual(0.25);
  expect.soft(metrics.splitThreatFraction).toBeGreaterThanOrEqual(0.4);
  expect.soft(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
  expect.soft(metrics.maxPromptGapSeconds).toBeLessThan(20);
}, 120_000);


it('brings larger late raiding companies into the garrison fight during the report mission', () => {
  const known = new Set<number>();
  const lateRaids: number[][] = [];
  let fought = false;
  // Allow time for a four-man raid to reach Brand before the faster couriers get home.
  const result = playMission('medium', 6, false, sim => {
    const arrivals = sim.dots.filter(d => d.side === 'B' && !known.has(d.id) && d.pos.x < 100);
    for (const dot of sim.dots) known.add(dot.id);
    if (arrivals.length >= 4) lateRaids.push(arrivals.map(d => d.id));
    fought ||= sim.dots.some(d => lateRaids.some(raid => raid.includes(d.id)) && d.hp < d.maxHp);
  });
  expect(result?.winner).toBe('A');
  expect(lateRaids.length).toBeGreaterThanOrEqual(1);
  expect(fought).toBe(true);
}, 120_000);

describe('The Hunt for a first-timer (playtest 4)', { timeout: 120_000 }, () => {
  it('opens at most one new front in any 20 seconds and never more than two at once', () => {
    let fronts: FrontObserver | undefined;
    playMission('medium', 3, false, sim => { fronts ??= new FrontObserver(sim); fronts.sample(); });
    expect(fronts!.maxOpenedWithin(20)).toBeLessThanOrEqual(1);
    expect(fronts!.maxLive).toBeLessThanOrEqual(2);
  });

  it('calls the first courier down by name when he falls at the start, and plays on', () => {
    const sim = create('medium');
    sim.step(DT);
    sim.dots.find(d => d.entityId === 'runner')!.hp = -1000;
    advance(sim, 0.1);
    expect(sim.getMatchResult()).toBeNull();
    expect(sim.getDialogue().some(e => !e.order && e.lines.some(l => /runner is down/i.test(l.text)))).toBe(true);
  });

  it('keeps couriers copying in the marked ring unhurt while two hunters stand in it', () => {
    const sim = create('medium');
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    advance(sim, 20, () => sim.regions.some(r => r.id === 'lookout' && r.marked));
    const ring = point('lookout');
    const couriers = sim.dots.filter(d => d.side === 'A' && d.role === 'civilian');
    const guards = hunters(sim).slice(0, 2);
    let hurt = 0;
    for (let tick = 0; tick < 30 * 60 && sim.getMatchResult() === null; tick++) {
      couriers.forEach((d, i) => { d.pos = { x: ring.x + (i === 0 ? -3 : 3), y: ring.y }; d.vel = { x: 0, y: 0 }; });
      guards.forEach((d, i) => { d.pos = { x: ring.x, y: ring.y + (i === 0 ? -6 : 6) }; d.vel = { x: 0, y: 0 }; d.hp = d.maxHp; });
      for (const enemy of sim.dots.filter(d => d.side === 'B' && d.role !== 'civilian')) if (Math.hypot(enemy.pos.x - ring.x, enemy.pos.y - ring.y) > 30) enemy.pos = { x: ring.x + 10, y: ring.y + 1 };
      sim.step(DT);
      hurt = Math.max(hurt, ...couriers.map(d => d.maxHp - d.hp));
    }
    expect(hurt).toBe(0);
  });

  it('lets the couriers keep pace with the hunters on a shared order home', () => {
    const sim = create('easy');
    sim.step(DT);
    const party = escort(sim);
    const home = point('outpost');
    const toHome = (d: Dot): number => Math.hypot(d.pos.x - home.x, d.pos.y - home.y);
    const lag = (): number => Math.max(...party.filter(d => d.role === 'civilian').map(toHome)) - Math.min(...party.filter(d => d.role !== 'civilian').map(toHome));
    const before = lag();
    send(sim, party, home);
    advance(sim, 12);
    expect(lag() - before).toBeLessThan(10);
  });

  it('briefs mission 1 in at most three sentences', () => {
    expect(scenario.briefing.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 0).length).toBeLessThanOrEqual(3);
  });
});

describe('The Hunt lessons on a phone (playtest 5 focused, F3)', { timeout: 120_000 }, () => {
  const orders = (sim: Simulation) => sim.getDialogue().filter(e => e.order);
  const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
  const counter = (sim: Simulation, label: string) => {
    const objective = sim.getMatchStatus().objective!;
    return [objective.progress, ...(objective.also ?? [])].find(c => c?.label === label) ?? null;
  };
  const byTam = (sim: Simulation): Dot[] => hunters(sim).filter(d => /^hunter-[456]$/.test(d.entityId ?? ''));
  const bottomLeft = (sim: Simulation): Dot[] => hunters(sim).filter(d => /^hunter-[123]$/.test(d.entityId ?? ''));
  const off = (id: string, dx: number, dy: number): Vec2 => ({ x: point(id).x + dx, y: point(id).y + dy });
  const within = (dots: Dot[], id: string, r: number): number => dots.filter(d => Math.hypot(d.pos.x - point(id).x, d.pos.y - point(id).y) <= r).length;
  const text = (entry: { lines: { text: string }[] }): string => entry.lines.map(l => l.text).join(' ');
  /** Advance, returning the most hunters the ring held at once on the way. */
  function peak(sim: Simulation, ring: string, party: Dot[], seconds: number): number {
    let most = 0;
    for (let tick = 0; tick < seconds * 60 && sim.getMatchResult() === null; tick++) {
      sim.step(DT);
      most = Math.max(most, within(party, ring, (sim.regions.find(r => r.id === ring)! as { radius: number }).radius));
    }
    return most;
  }
  /** Past the first lesson with Tam's hunters standing in the right ring. */
  function split(): Simulation {
    const sim = create();
    sim.step(DT);
    send(sim, byTam(sim), point('mark-east'));
    advance(sim, 20, () => orders(sim).length >= 2);
    expect(orders(sim)).toHaveLength(2);
    return sim;
  }

  it.each([0, 1, 2])('starts the bottom-left hunters as one company: a hold on hunter %i takes all three, as on Tam\u2019s three', seed => {
    const sim = create();
    const company = (dots: Dot[]) => [...areaGrab(sim.dots, 'A', dots[seed]!.pos, 2).company(companyOf(sim.dots, 'A', [dots[seed]!.id]), [dots[seed]!.id])!.ids].sort((a, b) => a - b);
    expect(company(bottomLeft(sim))).toEqual(bottomLeft(sim).map(d => d.id).sort((a, b) => a - b));
    expect(company(byTam(sim))).toEqual(byTam(sim).map(d => d.id).sort((a, b) => a - b));
  });

  it('does not pass the first lesson for hunters who only walk through the ring and stop beyond it', () => {
    const sim = create();
    sim.step(DT);
    send(sim, byTam(sim), off('mark-east', 0, 20));
    expect(peak(sim, 'mark-east', byTam(sim), 15)).toBeGreaterThanOrEqual(2);
    expect(orders(sim)).toHaveLength(1);
    expect(line(sim)).toMatch(/hunters by Tam/);
    expect(counter(sim, 'right ring')).toMatchObject({ done: 0, target: 2 });
  });

  it('passes the first lesson a moment after the hunters stop in the ring, not while they arrive', () => {
    const sim = create();
    sim.step(DT);
    send(sim, byTam(sim), point('mark-east'));
    advance(sim, 15, () => within(byTam(sim), 'mark-east', 10) >= 2);
    advance(sim, 0.3);
    expect(orders(sim)).toHaveLength(1);
    advance(sim, 4, () => orders(sim).length >= 2);
    expect(orders(sim)).toHaveLength(2);
  });

  it.each([['right', 'mark-east', 0, -12], ['left', 'mark-west', 0, 12]] as const)('counts hunters stopped near the rim of the %s ring, where a phone drop lands', (_, ring, dx, dy) => {
    const sim = ring === 'mark-east' ? create() : split();
    if (ring === 'mark-east') sim.step(DT);
    const party = ring === 'mark-east' ? byTam(sim) : bottomLeft(sim);
    send(sim, party, off(ring, dx, dy));
    advance(sim, 15, () => orders(sim).length >= (ring === 'mark-east' ? 2 : 3));
    expect(within(party, ring, 10)).toBeLessThan(2);
    expect(orders(sim)).toHaveLength(ring === 'mark-east' ? 2 : 3);
  });

  it('never shows the match as in overtime while the lessons wait for the player', () => {
    const sim = split();
    expect(sim.getMatchStatus().overtime).toBe(false);
    send(sim, bottomLeft(sim), point('mark-west'));
    advance(sim, 10, () => orders(sim).length >= 3);
    expect(sim.getMatchStatus().overtime).toBe(false);
  });

  it('shows how many hunters stand in each ring against the two each needs', () => {
    const sim = split();
    expect(counter(sim, 'right ring')).toMatchObject({ done: 3, target: 2 });
    expect(counter(sim, 'left ring')).toMatchObject({ done: 0, target: 2 });
    send(sim, bottomLeft(sim), point('mark-west'));
    advance(sim, 8, () => (counter(sim, 'left ring')?.done ?? 0) >= 2);
    expect(counter(sim, 'left ring')!.done).toBeGreaterThanOrEqual(2);
  });

  it('passes the split when the second company comes in as one hunter and then two, after a first drop that walked through the ring', () => {
    const sim = split();
    send(sim, bottomLeft(sim), off('mark-west', 0, -24));
    expect(peak(sim, 'mark-west', bottomLeft(sim), 8)).toBeGreaterThanOrEqual(2);
    expect(orders(sim)).toHaveLength(2);
    send(sim, bottomLeft(sim).slice(0, 1), off('mark-west', -1, 0));
    advance(sim, 8);
    expect(orders(sim)).toHaveLength(2);
    send(sim, bottomLeft(sim).slice(1), off('mark-west', 2, 1));
    advance(sim, 10, () => orders(sim).length >= 3);
    expect(line(sim)).toMatch(/onto the scouts/);
  });

  it('names the right ring when the first company leaves it during the split, and goes on once it is back', () => {
    const sim = split();
    send(sim, byTam(sim), off('mark-east', 0, -30));
    advance(sim, 10, () => (counter(sim, 'right ring')?.done ?? 2) < 2);
    send(sim, bottomLeft(sim), point('mark-west'));
    advance(sim, 10);
    expect(orders(sim)).toHaveLength(2);
    expect(line(sim)).toMatch(/back in the right ring/);
    send(sim, byTam(sim), point('mark-east'));
    advance(sim, 10, () => orders(sim).length >= 3);
    expect(line(sim)).toMatch(/onto the scouts/);
  });

  it('calls the emptied right ring once, however often the hunters step in and out', () => {
    const sim = split();
    const heard = sim.getDialogue().length;
    for (let i = 0; i < 3; i++) {
      send(sim, byTam(sim), off('mark-east', 0, -30));
      advance(sim, 6);
      send(sim, byTam(sim), point('mark-east'));
      advance(sim, 6);
    }
    expect(sim.getDialogue().slice(heard).filter(e => /right ring/.test(text(e)))).toHaveLength(1);
  });

  it('does not take the whole party walking through one ring for a merged party', () => {
    const sim = create();
    sim.step(DT);
    send(sim, hunters(sim), off('mark-east', 0, -30));
    advance(sim, 12);
    expect(orders(sim)).toHaveLength(1);
    send(sim, hunters(sim), off('mark-east', 0, 30));
    expect(peak(sim, 'mark-east', hunters(sim), 15)).toBeGreaterThanOrEqual(5);
    expect(orders(sim)).toHaveLength(1);
  });

  it('never names a number of hunters that differs from what the ring counters ask for', () => {
    const sim = split();
    const lines = new Set<string>([line(sim)]);
    send(sim, byTam(sim), off('mark-east', 0, -30));
    advance(sim, 10, () => { lines.add(line(sim)); return false; });
    send(sim, byTam(sim), point('mark-east'));
    send(sim, bottomLeft(sim), point('mark-west'));
    advance(sim, 12, () => { lines.add(line(sim)); return false; });
    for (const entry of sim.getDialogue()) lines.add(text(entry));
    const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
    const named = [...lines].flatMap(l => [...l.matchAll(/\b(one|two|three|four|five|six) hunters\b/gi)].map(m => words[m[1]!.toLowerCase()]));
    expect(named.length).toBeGreaterThan(0);
    expect(named.every(n => n === counter(split(), 'right ring')!.target)).toBe(true);
  });

  it('tells a phone player in the first order that the men go to the pin above the thumb', () => {
    const sim = create();
    sim.step(DT);
    expect(orders(sim)).toHaveLength(1);
    expect(text(orders(sim)[0]!)).toMatch(/pin above your thumb/);
  });

  it('asks for the other hunters without an ambiguous \u201coutside the ring\u201d', () => {
    const sim = split();
    expect(text(orders(sim)[1]!)).toMatch(/other hunters/);
    expect(text(orders(sim)[1]!)).not.toMatch(/outside the ring/);
    expect(line(sim)).toMatch(/other hunters/);
    expect(line(sim)).not.toMatch(/outside the ring/);
  });

  it('says where the lookout is, and how to zoom back out to see it, when the scouts fall', () => {
    const sim = create();
    sim.step(DT);
    const heard = sim.getDialogue().length;
    for (const scout of scouts(sim)) scout.hp = -1000;
    advance(sim, 1);
    expect(text(orders(sim).at(-1)!)).toMatch(/lookout, top right/);
    expect(sim.getDialogue().slice(heard).filter(e => !e.order).some(e => /lost the lookout.*pinch or scroll.*zoom back out/i.test(text(e)))).toBe(true);
  });

  it.each([['right', 'mark-east'], ['left', 'mark-west']] as const)('leaves the scouts alone while hunters stand anywhere in the %s ring', (_, ring) => {
    const sim = create();
    sim.step(DT);
    const region = sim.regions.find(r => r.id === ring)!;
    expect(region.shape).toBe('circle');
    const radius = (region as { radius: number }).radius;
    const toward = { x: point('patrol').x - point(ring).x, y: point('patrol').y - point(ring).y };
    const len = Math.hypot(toward.x, toward.y);
    const edge = off(ring, toward.x / len * (radius - 2), toward.y / len * (radius - 2));
    send(sim, ring === 'mark-east' ? byTam(sim) : bottomLeft(sim), edge);
    advance(sim, 20);
    expect(scouts(sim)).toHaveLength(2);
    expect(hunters(sim).every(d => d.hp === d.maxHp)).toBe(true);
    expect(scouts(sim).every(d => d.hp === d.maxHp)).toBe(true);
  });
});

describe('The Hunt handoff from the scouts to the couriers (playtest 5 hunt-touch, G2)', { timeout: 120_000 }, () => {
  const orders = (sim: Simulation) => sim.getDialogue().filter(e => e.order);
  const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
  const counter = (sim: Simulation, label: string) => {
    const objective = sim.getMatchStatus().objective!;
    return [objective.progress, ...(objective.also ?? [])].find(c => c?.label === label) ?? null;
  };
  const text = (entry: { lines: { text: string }[] }): string => entry.lines.map(l => l.text).join(' ');
  const couriers = (sim: Simulation): Dot[] => sim.dots.filter(d => d.side === 'A' && d.role === 'civilian');
  const runner = (sim: Simulation): Dot | undefined => sim.dots.find(d => d.entityId === 'runner');
  const coveredCalls = (sim: Simulation, from: number) => sim.getDialogue().slice(from).filter(e => !e.order && /covered/i.test(text(e)));
  const wholeArmy = (sim: Simulation, target: Vec2): void => {
    applyMoveOrder(sim.dots, { owner: 'A', selection: { kind: 'all' }, path: [target] }, sim.navGrid);
  };
  /** Hold Tam where he stands, the runner beside him, and every hunter `distance` from him (the first `near` of them) or far off. */
  function stand(sim: Simulation, near: number, distance: number, seconds: number): void {
    const t = { ...tam(sim).pos };
    for (let tick = 0; tick < seconds * 60 && sim.getMatchResult() === null; tick++) {
      tam(sim).pos = { ...t };
      tam(sim).target = null;
      hunters(sim).forEach((d, i) => { d.pos = i < near ? { x: t.x + distance * Math.cos(i), y: t.y + distance * Math.sin(i) } : { x: 120, y: 200 + i }; d.vel = { x: 0, y: 0 }; d.target = null; });
      const r = runner(sim);
      if (r !== undefined) { r.pos = { x: t.x, y: t.y + 1 }; r.target = null; }
      sim.step(DT);
    }
  }
  /** The lessons played as the script asks, stopped on the tick the scouts' fall is called: the party stands where the lessons leave it. */
  function afterLessons(): Simulation {
    const sim = create('easy');
    sim.step(DT);
    send(sim, hunters(sim).slice(3), point('mark-east'));
    advance(sim, 30, () => orders(sim).length >= 2);
    send(sim, hunters(sim).slice(0, 3), point('mark-west'));
    advance(sim, 30, () => orders(sim).length >= 3);
    send(sim, hunters(sim).slice(0, 3), { ...scouts(sim)[0]!.pos });
    send(sim, hunters(sim).slice(3), { ...scouts(sim)[1]!.pos });
    advance(sim, 30, () => orders(sim).length >= 4);
    expect(orders(sim)).toHaveLength(4);
    return sim;
  }

  it('says in one order who the riders will come for, that two hunters beside them keep them safe, and to take everyone to the lookout', () => {
    const sim = afterLessons();
    const order = orders(sim).at(-1)!;
    expect(text(order)).toMatch(/before dark/i);
    expect(order.target).toEqual({ entityId: 'tam' });
    expect(text(order)).toMatch(/[Rr]iders.*me and the runner/);
    expect(text(order)).toMatch(/coming to you/);
    expect(text(order)).toMatch(/two hunters each/);
    expect(text(order)).toMatch(/Double-tap or double-click.*[Dd]rag.*second press.*lookout, top right/);
    expect(markers(sim)).toEqual(['lookout']);
  });

  it('brings Tam and the runner to the hunters when the scouts fall, so they are covered before the riders reach them without a player order', () => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    advance(sim, 4);
    expect(counter(sim, 'by Tam')!.done).toBeGreaterThanOrEqual(2);
    expect(coveredCalls(sim, heard)).toHaveLength(1);
    advance(sim, 8);
    expect(couriers(sim)).toHaveLength(2);
    expect(couriers(sim).map(d => d.hp)).toEqual(couriers(sim).map(d => d.maxHp));
  });

  it('never has more than two rider pairs east of the river at once before the copy, however long the party waits (fun audit §4.1)', () => {
    const sim = afterLessons();
    const riders = (): Dot[] => sim.dots.filter(d => d.side === 'B' && d.pos.x > 140);
    const seen = new Set<number>();
    let most = 0;
    for (let t = 0; t < 70 * 60 && sim.getMatchResult() === null; t++) {
      // The couriers stand unhurt so the riders keep coming; the hunters wait where the scouts fell.
      for (const d of sim.dots) if (d.side === 'A' && d.role === 'civilian') d.hp = d.maxHp;
      sim.step(DT);
      for (const d of riders()) seen.add(d.id);
      most = Math.max(most, riders().length);
    }
    expect(most).toBeLessThanOrEqual(4);
    expect(seen.size).toBeGreaterThanOrEqual(8);
  });

  it('shows on the strip how many hunters stand by Tam against the two that keep him safe, beside every loss limit', () => {
    const sim = afterLessons();
    expect(line(sim)).toMatch(/Keep two hunters by Tam and the runner.*Double-tap.*marked lookout.*top right/);
    expect(counter(sim, 'by Tam')).toMatchObject({ target: 2 });
    expect(counter(sim, 'by runner')).toMatchObject({ target: 2 });
    for (const label of ['dark', 'enemy at outpost', 'reports lost']) expect(counter(sim, label)).not.toBeNull();
  });

  it.each([[-1, 2, 1], [1, 0, 0]] as const)('counts two hunters %i units off the shield radius from Tam as %i by him, with %i covered call', (offset, count, calls) => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    stand(sim, 2, tam(sim).shield!.radius + offset, 1);
    expect(counter(sim, 'by Tam')!.done).toBe(count);
    expect(coveredCalls(sim, heard)).toHaveLength(calls);
  });

  it('counts the hunters by the runner apart from those by Tam', () => {
    const sim = afterLessons();
    const t = tam(sim).pos;
    for (let tick = 0; tick < 30; tick++) {
      hunters(sim).forEach((d, i) => { d.pos = { x: t.x + (i < 2 ? 4 * (i + 1) : -100), y: t.y + (i < 2 ? 0 : 40) }; d.vel = { x: 0, y: 0 }; d.target = null; });
      runner(sim)!.pos = { x: t.x + 60, y: t.y };
      sim.step(DT);
    }
    expect(counter(sim, 'by Tam')!.done).toBe(2);
    expect(counter(sim, 'by runner')!.done).toBe(0);
  });

  it('does not call Tam covered while the runner stands apart from every hunter', () => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    const t = tam(sim).pos;
    for (let tick = 0; tick < 60; tick++) {
      hunters(sim).forEach((d, i) => { d.pos = { x: t.x + (i < 2 ? 4 * (i + 1) : -100), y: t.y + (i < 2 ? 0 : 40) }; d.vel = { x: 0, y: 0 }; d.target = null; });
      runner(sim)!.pos = { x: t.x + 60, y: t.y };
      sim.step(DT);
    }
    expect(coveredCalls(sim, heard)).toHaveLength(0);
  });

  it('calls Tam covered once however often the hunters step away and come back', () => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    for (let i = 0; i < 3; i++) {
      stand(sim, 2, 10, 0.5);
      stand(sim, 0, 10, 0.5);
    }
    expect(coveredCalls(sim, heard)).toHaveLength(1);
  });

  it('never leaves the strip saying Tam is covered once his hunters have left him: the counter shows how many are by him', () => {
    const sim = afterLessons();
    stand(sim, 2, 10, 1);
    stand(sim, 0, 10, 1);
    expect(line(sim)).not.toMatch(/covered/);
    expect(line(sim)).toMatch(/Keep two hunters by Tam and the runner/);
    expect(counter(sim, 'by Tam')!.done).toBe(0);
  });

  it.each([0, 4, 10])('keeps both couriers unhurt to the lookout for a player who double-taps and drags to the lookout %i s after the order', late => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    advance(sim, late);
    wholeArmy(sim, point('lookout'));
    advance(sim, 30, () => /Hold the lookout/.test(line(sim)));
    expect(line(sim)).toMatch(/Hold the lookout/);
    expect(couriers(sim)).toHaveLength(2);
    expect(couriers(sim).map(d => d.hp)).toEqual(couriers(sim).map(d => d.maxHp));
    expect(coveredCalls(sim, heard)).toHaveLength(1);
    expect(sim.getDialogue().slice(heard).filter(e => e.order).map(e => e.target)).toEqual([{ regionId: 'lookout' }]);
  });

  it('does not call Tam covered once the couriers have reached the lookout', () => {
    const sim = afterLessons();
    const look = point('lookout');
    for (const d of [...couriers(sim), hunters(sim)[0]!]) d.pos = { ...look };
    send(sim, [...couriers(sim), hunters(sim)[0]!], look);
    advance(sim, 5, () => /Hold the lookout/.test(line(sim)));
    expect(line(sim)).toMatch(/Hold the lookout/);
    const heard = sim.getDialogue().length;
    hunters(sim)[1]!.pos = { x: look.x + 4, y: look.y };
    send(sim, [hunters(sim)[1]!], { x: look.x + 4, y: look.y });
    advance(sim, 4);
    expect(line(sim)).toMatch(/Hold the lookout/);
    expect(line(sim)).not.toMatch(/covered/);
    expect(coveredCalls(sim, heard)).toHaveLength(0);
  });

  it('keeps the courier-down line, not the covered call, once a courier has fallen', () => {
    const sim = afterLessons();
    const heard = sim.getDialogue().length;
    runner(sim)!.hp = -1000;
    advance(sim, 1);
    expect(line(sim)).toMatch(/runner is down/);
    stand(sim, 2, 10, 1);
    expect(line(sim)).toMatch(/runner is down/);
    expect(coveredCalls(sim, heard)).toHaveLength(0);
  });
});

describe('The Hunt copy at the lookout and the run home (playtest 5 hunt-touch, H1\u2013H4)', { timeout: 120_000 }, () => {
  const line = (sim: Simulation): string => sim.getMatchStatus().objective?.text ?? '';
  const labels = (sim: Simulation): string[] => {
    const o = sim.getMatchStatus().objective;
    return [o?.progress, ...(o?.also ?? [])].map(c => c?.label ?? '');
  };
  const counter = (sim: Simulation, label: string) => {
    const o = sim.getMatchStatus().objective!;
    return [o.progress, ...(o.also ?? [])].find(c => c?.label === label) ?? null;
  };
  const courier = (sim: Simulation, id: 'tam' | 'runner'): Dot | undefined => sim.dots.find(d => d.entityId === id && d.hp > 0);
  const lossLimits = ['dark', 'enemy at outpost', 'reports lost'];
  const orderAt = (sim: Simulation, regionId: string): boolean =>
    sim.getDialogue().some(e => e.order && e.target !== null && 'regionId' in e.target && e.target.regionId === regionId);
  const bothAlive = (sim: Simulation): boolean => courier(sim, 'tam') !== undefined && courier(sim, 'runner') !== undefined;
  /** The scouts fallen and the couriers with two hunters on the lookout, stopped on the tick the copy is called. */
  function atCopy(): Simulation & { guards: Dot[] } {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    sim.step(DT);
    const guards = hunters(sim).slice(0, 2);
    const party = [...sim.dots.filter(d => d.side === 'A' && d.role === 'civilian'), ...guards];
    for (const d of party) d.pos = point('lookout');
    send(sim, party, point('lookout'));
    advance(sim, 3, () => orderAt(sim, 'lookout'));
    expect(orderAt(sim, 'lookout')).toBe(true);
    expect(bothAlive(sim)).toBe(true);
    return Object.assign(sim, { guards });
  }
  function atHome(): Simulation {
    const sim = atCopy();
    advance(sim, 12, () => orderAt(sim, 'outpost'));
    expect(orderAt(sim, 'outpost')).toBe(true);
    expect(bothAlive(sim)).toBe(true);
    return sim;
  }

  it('counts the hunters by Tam and by the runner through the copy, beside the report clock and every loss limit', () => {
    const sim = atCopy();
    expect(labels(sim)).toEqual(expect.arrayContaining(['report', 'by Tam', 'by runner', ...lossLimits]));
    expect(counter(sim, 'by Tam')).toMatchObject({ done: 2, target: 2 });
    expect(counter(sim, 'by runner')).toMatchObject({ done: 2, target: 2 });
    sim.guards[0]!.pos = { x: point('lookout').x - 40, y: point('lookout').y + 20 };
    sim.guards[0]!.target = null;
    advance(sim, 0.1);
    expect(counter(sim, 'by Tam')).toMatchObject({ done: 1, target: 2 });
  });

  it('pauses for the copy order, so Brand\u2019s garrison line is read', () => {
    const sim = atCopy();
    const copy = sim.getDialogue().find(e => e.order && e.target !== null && 'regionId' in e.target && e.target.regionId === 'lookout')!;
    expect(copy).toMatchObject({ order: true, pause: true });
    expect(copy.lines.some(l => l.speaker === 'brand' && /garrison/.test(l.text))).toBe(true);
  });

  it('keeps the copy instruction and its counts on show', () => {
    const sim = atCopy();
    expect(line(sim)).toMatch(/two hunters by Tam and the runner/);
    expect(labels(sim)).toEqual(expect.arrayContaining(['by Tam', 'by runner']));
  });

  it.each(['runner', 'tam'] as const)('names the courier left and counts only his guards when the %s falls during the copy', dead => {
    const sim = atCopy();
    const [alive, label] = dead === 'tam' ? ['the runner', 'by runner'] : ['Tam', 'by Tam'];
    courier(sim, dead)!.hp = -1000;
    advance(sim, 0.2);
    expect(sim.getMatchResult()).toBeNull();
    expect(line(sim)).toMatch(new RegExp(`two hunters by ${alive}\\b`));
    expect(line(sim)).not.toMatch(dead === 'tam' ? /\bTam\b(?! is down)/ : /runner(?! is down)/);
    expect(labels(sim)).toEqual(expect.arrayContaining(['report', label, ...lossLimits]));
    expect(labels(sim)).not.toContain(dead === 'tam' ? 'by Tam' : 'by runner');
  });

  it('tells the player when the copy is done to double-tap and take a courier and a fighter to Brand, with each courier\u2019s guards counted', () => {
    const sim = atHome();
    expect(line(sim)).toMatch(/Double-tap.*courier and a fighter.*Brand at the outpost, far left/);
    expect(labels(sim)).toEqual(expect.arrayContaining(['by Tam', 'by runner', ...lossLimits]));
    expect(counter(sim, 'by runner')).toMatchObject({ target: 2 });
  });

  it('keeps the way home on the strip while the host comes on and Brand calls it', () => {
    const sim = atHome();
    const heard = sim.getDialogue().length;
    const hostCalled = () => sim.getDialogue().slice(heard).some(e => e.lines.some(l => l.speaker === 'brand' && /army.*report/.test(l.text)));
    const couriers = sim.dots.filter(d => d.side === 'A' && d.role === 'civilian');
    for (let tick = 0; tick < 30 * 60 && !hostCalled(); tick++) {
      for (const d of couriers) d.hp = d.maxHp;
      sim.step(DT);
    }
    advance(sim, 1);
    expect(hostCalled()).toBe(true);
    expect(sim.getMatchResult()).toBeNull();
    expect(line(sim)).toMatch(/Double-tap.*Brand at the outpost, far left/);
  });

  it.each(['runner', 'tam'] as const)('still says where home is and counts the living courier\u2019s guards when the %s falls on the way', dead => {
    const sim = atHome();
    const label = dead === 'tam' ? 'by runner' : 'by Tam';
    courier(sim, dead)!.hp = -1000;
    advance(sim, 0.2);
    expect(sim.getMatchResult()).toBeNull();
    expect(line(sim)).toMatch(/Double-tap.*Brand at the outpost, far left/);
    expect(line(sim)).toMatch(dead === 'tam' ? /\btake the runner\b/i : /\btake Tam\b/i);
    expect(line(sim)).not.toMatch(/lookout/);
    expect(line(sim)).not.toMatch(dead === 'tam' ? /\bTam\b(?! is down)/ : /runner(?! is down)/);
    expect(labels(sim)).toEqual(expect.arrayContaining([label, ...lossLimits]));
    expect(labels(sim)).not.toContain(dead === 'tam' ? 'by Tam' : 'by runner');
  });

  it.each(['runner', 'tam'] as const)('names the courier left and counts only his guards when the %s falls before the lookout', dead => {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    advance(sim, 0.5);
    courier(sim, dead)!.hp = -1000;
    advance(sim, 0.2);
    expect(sim.getMatchResult()).toBeNull();
    expect(line(sim)).toMatch(dead === 'tam' ? /two hunters by the runner\b/i : /two hunters by Tam\b/);
    expect(line(sim)).not.toMatch(dead === 'tam' ? /\bTam\b(?! is down)/ : /runner(?! is down)/);
    expect(line(sim)).toMatch(/marked lookout/);
    expect(labels(sim)).toEqual(expect.arrayContaining([dead === 'tam' ? 'by runner' : 'by Tam', ...lossLimits]));
    expect(labels(sim)).not.toContain(dead === 'tam' ? 'by Tam' : 'by runner');
  });

  it.each(['runner', 'tam'] as const)('names only the courier left on the strip the moment the copy order opens, when the %s fell on the way', dead => {
    const sim = create();
    sim.step(DT);
    for (const scout of scouts(sim)) scout.hp = -1000;
    sim.step(DT);
    courier(sim, dead)!.hp = -1000;
    sim.step(DT);
    const party = [courier(sim, dead === 'tam' ? 'runner' : 'tam')!, ...hunters(sim).slice(0, 2)];
    for (const d of party) d.pos = point('lookout');
    send(sim, party, point('lookout'));
    advance(sim, 3, () => orderAt(sim, 'lookout'));
    expect(orderAt(sim, 'lookout')).toBe(true);
    expect(labels(sim)).toContain('report');
    expect(labels(sim)).not.toContain(dead === 'tam' ? 'by Tam' : 'by runner');
    const copy = sim.getDialogue().find(e => e.order && e.target !== null && 'regionId' in e.target && e.target.regionId === 'lookout')!;
    expect(copy.lines.map(l => l.speaker)).not.toContain('tam');
  });

  it('names only the courier left on the strip the moment the home order opens, when one fell during the copy', () => {
    const sim = atCopy();
    courier(sim, 'runner')!.hp = -1000;
    const t = courier(sim, 'tam')!;
    for (let tick = 0; tick < 15 * 60 && !orderAt(sim, 'outpost') && sim.getMatchResult() === null; tick++) {
      t.hp = t.maxHp;
      sim.step(DT);
    }
    expect(orderAt(sim, 'outpost')).toBe(true);
    expect(line(sim)).toMatch(/runner is down.*Double-tap/);
    expect(labels(sim)).not.toContain('by runner');
  });

  it('calls the fallen courier by name once, through the copy and on the way home', () => {
    const sim = atCopy();
    const heard = sim.getDialogue().length;
    courier(sim, 'runner')!.hp = -1000;
    const t = courier(sim, 'tam')!;
    for (let tick = 0; tick < 15 * 60 && sim.getMatchResult() === null; tick++) {
      t.hp = t.maxHp;
      sim.step(DT);
    }
    expect(orderAt(sim, 'outpost')).toBe(true);
    const calls = sim.getDialogue().slice(heard).filter(e => e.lines.some(l => /\bis down\b/i.test(l.text)));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.order).toBe(false);
    expect(calls[0]!.lines.map(l => l.text).join(' ')).toMatch(/runner is down/i);
  });

  it('has Brand distinguish a stationary garrison from one that joins group moves', () => {
    const joins = /garrison moves with you/i;
    const stays = /garrison stays here/i;
    const said: { text: string; tick: number; garrisonOrderable: boolean }[] = [];
    let seen = 0;
    let joinedTick = -1;
    let frame = 0;
    playMission('easy', 3, false, sim => {
      frame++;
      const orderable = sim.dots.some(d => d.entityId?.startsWith('garrison-') && grabbable(d, 'A'));
      if (orderable && joinedTick < 0) joinedTick = frame;
      for (const entry of sim.getDialogue().slice(seen)) for (const l of entry.lines) {
        if (l.speaker === 'brand' && /garrison/i.test(l.text)) said.push({ text: l.text, tick: frame, garrisonOrderable: orderable });
      }
      seen = sim.getDialogue().length;
    }, false);
    expect(joinedTick).toBeGreaterThan(0);
    for (const s of said) {
      if (joins.test(s.text)) expect(s.garrisonOrderable, s.text).toBe(true);
      else if (stays.test(s.text)) expect(s.garrisonOrderable, s.text).toBe(false);
    }
    expect(said.some(s => stays.test(s.text))).toBe(true);
    const told = said.filter(s => joins.test(s.text));
    expect(told).toHaveLength(1);
    expect(Math.abs(told[0]!.tick - joinedTick)).toBeLessThanOrEqual(60);
  });
});

it('explains the Hunt and every way to lose before the first gesture', () => {
  const sim = create();
  sim.step(DT);
  const opening = sim.getDialogue()[0]!.lines.map(l => l.text).join(' ');
  expect(opening).toMatch(/scouts.*lookout.*Brand/i);
  const losses = {
    reportLost: /lose both couriers/i,
    huntersLost: /last fighter/i,
    unseen: /before dark/i,
    tooLate: /six enemies.*outpost/i,
  };
  expect(Object.keys(losses).sort()).toEqual(lossReasons('hunt'));
  for (const [reason, phrase] of Object.entries(losses)) expect(opening, reason).toMatch(phrase);
});
