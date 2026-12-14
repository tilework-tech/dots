import { describe, expect, it } from 'vitest';
import { expectNoControlWords, expectStatedAtStart } from './spoken-goals.testkit';

import { AiController } from '../ai/controller';
import { SinglePlayerDriver } from '../ai/driver';
import { createMatchSimulation } from '../app/match';
import { objectivesForDef } from '../app/setup';
import { createDot, Simulation, type AiTier, type MatchResult, type Vec2 } from '../core/index';
import { LockstepSession } from '../net/lockstep';
import { hudViewModel } from '../render/hud';
import { getScenario } from './catalogue';
import { scenarioMatchDefinition } from './scenario';
import { PaceObserver } from './pace.testkit';
import { FrontObserver } from './fronts.testkit';
import { DialogueDirector } from '../app/dialogue';

const DT = 1 / 60;
const MAX_TICKS = 60 * 60 * 6;

function entity(id: string): { pos: Vec2 } {
  const found = getScenario('outpost')!.map.entities.find((e) => e.id === id);
  if (found === undefined) throw new Error(`Outpost map has no entity '${id}'`);
  return found as { pos: Vec2 };
}

/** The centre of the mission's `exit` region — the line the player withdraws to. */
const HOME: Vec2 = entity('exit').pos;

/**
 * Play Outpost headlessly against the AI. The player's whole force is ordered onto
 * the outpost at the start — or, with `pickets` 'stay', only the company, the pickets
 * keeping their posts — and sent to `HOME` at `withdrawAtTick` (never, if null).
 * `watch` sees the sim after every tick.
 */
function playOutpost(
  withdrawAtTick: number | null,
  tier: AiTier = 'easy',
  watch?: (sim: Simulation) => void,
  pickets: 'gather' | 'stay' = 'gather',
  responsive = false,
): MatchResult | null {
  const def = scenarioMatchDefinition(getScenario('outpost')!, 3, tier);
  const { sim } = createMatchSimulation(def);
  const driver = new SinglePlayerDriver(
    new LockstepSession({ localPlayer: 'A' }),
    new AiController('B', { difficulty: tier, objectivesFor: objectivesForDef(def) }),
  );
  const defend = responsive ? defenceOrders(sim) : undefined;
  for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
    if (t === 0 && withdrawAtTick !== 0 && !responsive) {
      const outpost = entity('outpost').pos;
      const company = sim.dots.filter((d) => d.side === 'A' && Math.hypot(d.pos.x - outpost.x, d.pos.y - outpost.y) <= 14);
      const selection =
        pickets === 'gather' ? ({ kind: 'all' } as const) : ({ kind: 'ids', ids: company.map((d) => d.id) } as const);
      driver.queueOrder({ owner: 'A', selection, path: [outpost] });
    }
    if (defend !== undefined && (withdrawAtTick === null || t < withdrawAtTick)) for (const order of defend(t)) driver.queueOrder(order);
    if (t === withdrawAtTick) driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [HOME] });
    driver.runFrame(sim, DT, 1);
    watch?.(sim);
  }
  return sim.getMatchResult();
}

/** Coarse company orders, delayed two seconds after a visible volley or allied arrival. */
function defenceOrders(sim: Simulation): (tick: number) => import('../input/order').MoveOrder[] {
  const ours = sim.dots.filter(d => d.side === 'A');
  const groups = {
    north: ours.filter(d => d.entityId?.startsWith('outpost-company') && Number(d.entityId.split('-').pop()) <= 12 || /spring-picket|knoll-watch/.test(d.entityId ?? '')).map(d => d.id),
    east: ours.filter(d => d.entityId?.startsWith('outpost-company') && Number(d.entityId.split('-').pop()) > 12 || d.entityId?.startsWith('bridge-picket')).map(d => d.id),
    reserve: ours.filter(d => d.entityId?.startsWith('road-reserve')).map(d => d.id),
    hamlet: ours.filter(d => d.entityId?.startsWith('hamlet-militia')).map(d => d.id),
  };
  const pending: { due: number; ids: number[]; target: Vec2 }[] = [];
  const sheltered = new Map<string, { region: string; returnAt: number }>();
  const seen = new Set(ours.map(d => d.id));
  return tick => {
    if (tick === 0) {
      pending.push({ due: 120, ids: groups.north, target: { x: 220, y: 82 } },
        { due: 120, ids: groups.east, target: { x: 240, y: 120 } },
        { due: 120, ids: groups.reserve, target: entity('outpost-yard').pos },
        { due: 120, ids: groups.hamlet, target: entity('hamlet-yard').pos });
    }
    const fresh = sim.dots.filter(d => d.side === 'A' && !seen.has(d.id));
    if (fresh.length > 0) {
      fresh.forEach(d => seen.add(d.id)); groups.hamlet.push(...fresh.map(d => d.id));
      pending.push({ due: tick + 120, ids: fresh.map(d => d.id), target: entity('hamlet-yard').pos });
    }
    for (const [name, ids] of Object.entries(groups)) {
      const company = sim.dots.filter(d => ids.includes(d.id));
      if (company.length === 0) continue;
      const center = { x: company.reduce((n, d) => n + d.pos.x, 0) / company.length, y: company.reduce((n, d) => n + d.pos.y, 0) / company.length };
      const shell = sim.getBombardments().find(b => {
        const r = sim.regions.find(r => r.id === b.regionId)!;
        return r.shape === 'rect' ? Math.abs(center.x - r.pos.x) < r.width / 2 + 8 && Math.abs(center.y - r.pos.y) < r.height / 2 + 8 : Math.hypot(center.x - r.pos.x, center.y - r.pos.y) < r.radius + 8;
      });
      if (shell !== undefined && shell.warningTicks > 0 && !sheltered.has(name)) {
        sheltered.set(name, { region: shell.regionId, returnAt: tick + shell.warningTicks + shell.remainingTicks });
        pending.push({ due: tick + 120, ids, target: name === 'hamlet' || name === 'reserve' && center.x < 130 ? { x: 92, y: 136 } : { x: 186, y: 120 } });
      }
      const dodge = sheltered.get(name);
      if (dodge !== undefined && tick > dodge.returnAt) {
        sheltered.delete(name);
        pending.push({ due: tick + 120, ids, target: entity(name === 'hamlet' ? 'hamlet-yard' : 'outpost-yard').pos });
      }
    }
    const ready = pending.filter(order => order.due <= tick);
    for (const order of ready) pending.splice(pending.indexOf(order), 1);
    return ready.map(({ ids, target }) => ({ owner: 'A', selection: { kind: 'ids' as const, ids }, path: [target] }));
  };
}

interface Recording {
  result: MatchResult | null;
  /** Each distinct counter value, in the order shown, and the counter's target. */
  counts: number[];
  target: number | undefined;
  /** Each distinct value of the road's cut-off counter shown beside it. */
  beside: number[];
}

const holdTicks = getScenario('outpost')!.ruleset.timers.find((t) => t.id === 'hold')!.startTicks;
let onTime: Recording | undefined;

/** The easy-tier game where the force holds and withdraws the moment the hold is up, recorded once. */
function withdrawOnTime(): Recording {
  if (onTime !== undefined) return onTime;
  const rec: Recording = { result: null, counts: [], target: undefined, beside: [] };
  rec.result = playOutpost(holdTicks, 'easy', (sim) => {
    const objective = sim.getMatchStatus().objective;
    if (objective === undefined) return;
    if (objective.progress !== null && /west edge/.test(objective.progress.label ?? '')) {
      rec.target = objective.progress.target;
      if (rec.counts[rec.counts.length - 1] !== objective.progress.done) rec.counts.push(objective.progress.done);
    }
    const beside = objective.also?.find((c) => /road cut/i.test(c.label ?? ''));
    if (beside !== undefined) {
      if (rec.beside[rec.beside.length - 1] !== beside.done) rec.beside.push(beside.done);
    }
  }, 'gather', true);
  onTime = rec;
  return rec;
}

// Each case plays a whole mission headlessly, so it needs more headroom than the
// global test timeout under a loaded parallel run.
describe('Outpost mission', { timeout: 120_000 }, () => {
  it('is lost when the player abandons the defended places before holding them', () => {
    expect(playOutpost(0)?.winner).toBe('B');
  });

  it('is won on Easy by splitting the defence, dodging the marked volleys and withdrawing west', () => {
    expect(withdrawOnTime().result).toEqual({ winner: 'A', reason: 'withdrew' });
  });

  it('is lost, not left hanging, when the pickets stay at their posts and no one ever falls back', () => {
    const result = playOutpost(null, 'easy', undefined, 'stay');
    expect(result?.winner).toBe('B');
  });

  it('counts the force out on the withdrawal as a tally, with the road\'s cut-off counting up beside it', () => {
    const { counts, target, beside } = withdrawOnTime();

    // Once the hold is done the line carries the cut-off, counting up to it.
    expect(beside.length).toBeGreaterThan(1);
    expect(beside).toEqual([...beside].sort((a, b) => a - b));
    // The count out is a tally: no number is held out to reach.
    expect(target).toBeUndefined();
    expect(counts[counts.length - 1]).toBeGreaterThan(0);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
  });

  it('counts the hold on the objective line, so no clock stands spent at zero through the fall-back', () => {
    const lines: string[] = [];
    playOutpost(holdTicks, 'easy', (sim) => {
      const objective = sim.getMatchStatus().objective;
      if (objective === undefined) return;
      const labels = [objective.progress, ...(objective.also ?? [])].map((c) => c?.label ?? '').join('+');
      if (lines[lines.length - 1] !== labels) lines.push(labels);
    }, 'gather', true);

    expect(lines[0]).toMatch(/hold/);
    expect(Number.isFinite(getScenario('outpost')!.timeLimit)).toBe(false);
  });

  it('is won when the road is cut with four or fewer still on the field, and lost with five', () => {
    const cutWith = (left: number): MatchResult | null => {
      const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('outpost')!, 3, 'easy'));
      let stay: Set<number> | undefined;
      for (let t = 0; t < MAX_TICKS && sim.getMatchResult() === null; t++) {
        for (const d of sim.dots) if (d.side === 'B') d.hp = -1000;
        if (stay === undefined && sim.getMatchStatus().objective?.text.startsWith('Fall back west')) stay = new Set(sim.dots.filter(d => d.side === 'A').slice(0, left).map(d => d.id));
        // All but `left` of ours reach the edge; those few stay out on the field, by the outpost.
        if (stay !== undefined) sim.dots.filter(d => d.side === 'A').forEach((d, i) => {
          if (stay!.has(d.id)) d.pos = { x: 196 + (d.id % 8) * 3, y: 120 };
          else if ((sim.getMatchStatus().objective?.progress?.done ?? 0) === 0) d.pos = { x: HOME.x - 2, y: 8 + ((i * 4) % 224) };
          else d.hp = -1000; // any not yet off the edge fall on the road
        });
        sim.step(DT);
      }
      return sim.getMatchResult();
    };
    expect(cutWith(4)).toEqual({ winner: 'A', reason: 'withdrew' });
    expect(cutWith(5)).toEqual({ winner: 'B', reason: 'cutOff' });
  });

  it('sends each new assault at whichever post holds fewer of ours', () => {
    const target = (outpost: number, hamlet: number): 'outpost' | 'hamlet' => {
      const scenario = structuredClone(getScenario('outpost')!);
      scenario.map.entities = scenario.map.entities.filter(e => e.kind !== 'unit');
      // Only the first new assault (from the bridge, 14 s): no opening waves, raids or volleys to confuse the count.
      scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => !/^a-(wave|party|hamlet-raid|archers|reinforcements)|^a-new-assault-[2-9]/.test(t.id));
      const place = (n: number, at: Vec2, from: number) => { for (let i = 0; i < n; i++) scenario.map.entities.push({ kind: 'unit', id: `post-${from + i}`, side: 'A', role: 'combatant', hp: 1000, pos: { x: at.x - 8 + (i % 5) * 4, y: at.y - 8 + Math.floor(i / 5) * 4 } } as never); };
      place(outpost, entity('outpost').pos, 0);
      place(hamlet, entity('hamlet').pos, 100);
      const { sim } = createMatchSimulation(scenarioMatchDefinition(scenario, 3, 'easy'));
      // The hamlet's way is round by the wood and the north lane; the outpost's is along the road.
      let north = Infinity;
      for (let t = 0; t < 40 * 60; t++) {
        sim.step(DT);
        for (const d of sim.dots) if (d.side === 'B') north = Math.min(north, d.pos.y);
      }
      expect(north).toBeLessThan(Infinity);
      return north < 60 ? 'hamlet' : 'outpost';
    };
    expect(target(20, 8)).toBe('hamlet');
    expect(target(8, 20)).toBe('outpost');
  });

  // A data-completeness guard: every ending the ruleset authors must have banner text.
  it('explains every way the mission can end on the result banner', () => {
    const { ruleset } = getScenario('outpost')!;
    const endings = ruleset.triggers.flatMap((t) =>
      t.effects.flatMap((e) =>
        e.kind === 'declareVictory' || e.kind === 'declareDefeat' || e.kind === 'endMatch' ? [e.reason ?? t.id] : [],
      ),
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


describe('Outpost split defence', { timeout: 120_000 }, () => {
  it('shows both threatened places on the opening line and loses when the hamlet is abandoned', () => {
    const def = scenarioMatchDefinition(getScenario('outpost')!, 3, 'medium');
    const { sim } = createMatchSimulation(def);
    const driver = new SinglePlayerDriver(new LockstepSession({ localPlayer: 'A' }),
      new AiController('B', { difficulty: 'medium', objectivesFor: objectivesForDef(def) }));
    driver.queueOrder({ owner: 'A', selection: { kind: 'all' }, path: [entity('outpost').pos] });
    driver.runFrame(sim, DT, 1);
    const opening = sim.getMatchStatus().objective;
    expect(opening?.text).toMatch(/hamlet/i);
    expect(opening?.also?.some(c => /hamlet/i.test(c.label ?? '') && c.target === 1 && c.done === 1)).toBe(true);
    for (let tick = 1; tick < 90 * 60 && sim.getMatchResult() === null; tick++) driver.runFrame(sim, DT, 1);
    expect(sim.getMatchResult()).toEqual({ winner: 'B', reason: 'hamletLost' });
  });
});


it('makes a full ignored archer volley cost a stationary veteran about half its health, not its life', () => {
  const definition = scenarioMatchDefinition(getScenario('outpost')!, 3, 'medium');
  const volley = definition.ruleset!.triggers.flatMap(t => t.effects).find(e => e.kind === 'bombard')!;
  const regions = getScenario('outpost')!.map.entities.filter(e => e.kind === 'region');
  const sim = new Simulation({ reinforcementPool: 0, regions, regenDelay: 10,
    ruleset: { timers: [], triggers: [{ id: 'volley', when: 'everyTick', once: true, enabled: true, conditions: [], effects: [volley] }] } });
  const veteran=definition.map!.entities.find(e=>e.kind==='unit'&&e.side==='A');
  if(veteran?.kind!=='unit'||veteran.hp===undefined)throw new Error('Outpost veterans need authored health');
  sim.addDot(createDot({ id: 1, side: 'A', pos: { x: 200, y: 108 }, maxHp: veteran.hp }));
  if(volley.kind!=='bombard')throw new Error('Outpost needs a warned volley');
  for (let tick = 0; tick <= volley.warnTicks+volley.ticks; tick++) sim.step(DT);
  const dot = sim.dots.find(d => d.id === 1)!;
  expect(sim.getLostCount('A')).toBe(0);
  expect(dot.hp / veteran.hp).toBeGreaterThan(0.35);
  expect(dot.hp / veteran.hp).toBeLessThan(0.65);
});



it.each([
  {weak: 'shallows', counts: [18,8,0], minimumY:150, maximumY:240},
  {weak: 'wood', counts: [18,0,8], minimumY:0, maximumY:100},
  {weak: 'bridge', counts: [0,8,18], minimumY:105, maximumY:140},
])('changes its approach when $weak is the least-defended crossing', ({counts,minimumY,maximumY}) => {
  const scenario = structuredClone(getScenario('outpost')!);
  scenario.map.entities = scenario.map.entities.filter(e => e.kind !== 'unit');
  ['bridge-watch','wood-watch','shallows-watch-zone'].forEach((region,index)=>{
    const position = entity(region).pos;
    for(let i=0;i<counts[index]!;i++) scenario.map.entities.push({
      kind:'unit',id:`test-${region}-${i}`,side:'A',role:'combatant',
      pos:{x:position.x+(i%6)*2-5,y:position.y+Math.floor(i/6)*2-2},
    });
  });
  scenario.ruleset.triggers = scenario.ruleset.triggers.filter(t => t.id === 'a-wave-1');
  const {sim}=createMatchSimulation(scenarioMatchDefinition(scenario,3,'medium'));
  for(let tick=0;tick<14*60;tick++)sim.step(DT);
  const attackers=sim.dots.filter(d=>d.side==='B');
  expect(attackers.length).toBeGreaterThan(0);
  const meanY=attackers.reduce((sum,d)=>sum+d.pos.y,0)/attackers.length;
  expect(meanY).toBeGreaterThan(minimumY);
  expect(meanY).toBeLessThan(maximumY);
});


it('keeps overlapping assaults in contact while a responsive garrison withdraws', () => {
  let observer: PaceObserver | undefined;
  const result = playOutpost(75 * 60 + 180, 'medium', sim => {
    observer ??= new PaceObserver(sim, { world: getScenario('outpost')!.map.bounds });
    observer.sample();
  }, 'stay', true);
  const metrics = observer!.finish();
  expect.soft(result?.winner).toBe('A');
  // Playtest 4 item 4: the hamlet opens 20 s after the outpost, so the split and combat
  // shares sit below the pace spec's A8/A9 (see design/pace-tension/spec-notes.md).
  expect.soft(metrics.combatFraction).toBeGreaterThanOrEqual(0.35);
  expect.soft(metrics.splitThreatFraction).toBeGreaterThanOrEqual(0.3);
  expect.soft(metrics.firstContactSeconds).toBeLessThanOrEqual(15);
  expect.soft(metrics.maxPromptGapSeconds).toBeLessThan(20);
}, 120_000);


it('fights a fresh close pursuit after the withdrawal call', () => {
  const known = new Set<number>();
  let pursuit: number[] = [];
  let fought = false;
  const result = playOutpost(78 * 60, 'medium', sim => {
    const arrivals = sim.dots.filter(d => d.side === 'B' && !known.has(d.id) && d.pos.x < 150);
    for (const dot of sim.dots) known.add(dot.id);
    if (sim.getElapsed() > 75 && arrivals.length >= 4) pursuit = arrivals.map(d => d.id);
    fought ||= sim.dots.some(d => pursuit.includes(d.id) && d.hp < d.maxHp);
  }, 'stay', true);
  expect(result?.winner).toBe('A');
  expect(pursuit.length).toBeGreaterThanOrEqual(4);
  expect(fought).toBe(true);
}, 120_000);

describe('Outpost ramps one front at a time (playtest 4)', { timeout: 120_000 }, () => {
  /** The intended Medium defence, watched for fronts and for the objective line over the hamlet. */
  function watchedDefence(): { fronts: FrontObserver; raidsUncalled: number[]; result: MatchResult | null } {
    const fronts: { observer?: FrontObserver } = {};
    const yard = entity('hamlet-yard').pos;
    let calledAt = -Infinity;
    let inside = false;
    const raidsUncalled: number[] = [];
    const result = playOutpost(holdTicks, 'medium', (sim) => {
      fronts.observer ??= new FrontObserver(sim);
      fronts.observer.sample();
      const line = sim.getMatchStatus().objective?.text ?? '';
      if (/hamlet/i.test(line) && /raid/i.test(line)) calledAt = Math.max(calledAt, sim.getElapsed());
      const near = sim.dots.some((d) => d.side === 'B' && d.role !== 'civilian' && Math.hypot(d.pos.x - yard.x, d.pos.y - yard.y) <= 20);
      const holding = !/fall back|column/i.test(line);
      if (holding && near && !inside && sim.getElapsed() - calledAt > 12) raidsUncalled.push(sim.getElapsed());
      inside = near;
    }, 'gather', true);
    return { fronts: fronts.observer!, raidsUncalled, result };
  }

  it('opens at most one new front in any 20 seconds and never more than two at once', () => {
    const { fronts } = watchedDefence();
    expect(fronts.maxOpenedWithin(20)).toBeLessThanOrEqual(1);
    expect(fronts.maxLive).toBeLessThanOrEqual(2);
  });

  it('calls every raid on the hamlet during the hold as it sets off, not once it is outnumbered', () => {
    expect(watchedDefence().raidsUncalled).toEqual([]);
  });
});

describe('Outpost orders point where to go (playtest 5)', () => {
  function heard(seconds: number): { said: ReturnType<Simulation['getDialogue']>; focusAt: (s: number) => unknown } {
    const { sim } = createMatchSimulation(scenarioMatchDefinition(getScenario('outpost')!, 3, 'easy'));
    for (let t = 0; t < seconds * 60 && sim.getMatchResult() === null; t++) sim.step(1 / 60);
    const said = sim.getDialogue();
    const focusAt = (s: number): unknown => {
      const director = new DialogueDirector({ canPause: false, pauseForOrders: false, cast: {}, typingRate: Infinity });
      for (const entry of said.filter(e => e.tick <= s * 60)) director.receive([entry], { now: entry.tick / 60 });
      return director.focus();
    };
    return { said, focusAt };
  }

  it('keeps the hamlet ringed through the archers, whose call is chatter naming the stake, never a move', () => {
    const { said, focusAt } = heard(50);
    expect(focusAt(32)).toEqual({ pointId: 'hamlet' });
    expect(focusAt(40)).toEqual({ pointId: 'hamlet' });
    expect(focusAt(49)).toEqual({ pointId: 'hamlet' });
    const archers = said.find(e => /Archers/.test(e.lines[0]!.text))!;
    const words = archers.lines.map(l => l.text).join(' ');
    expect(archers.order).toBeFalsy();
    expect(words).toMatch(/post we hold hardest/);
    expect(words).not.toMatch(/step|out of the red|ring/i);
  });

  it('gives at most two orders in the twenty seconds after the first raid on the hamlet', () => {
    const { said } = heard(52);
    const orders = said.filter(e => e.order && e.tick >= 31 * 60 && e.tick < 51 * 60);
    expect(orders.length).toBeLessThanOrEqual(2);
  });
});

describe('outpost: the cast states the goal and every loss (no objective strip)', () => {
  it('opens with the goal and every way to lose it', () => expectStatedAtStart('outpost', { overrun: /at least one of us has to make it/i,
    goal: /hold the outpost and the hamlet for 75 seconds/i,
    outpostLost: /outpost and the hamlet.*lose either.*army/i,
    hamletLost: /hamlet.*lose either.*army/i,
    cutOff: /35 seconds.*west.*at least one.*leave five behind.*fail/i,
  }));
  it('never talks about controls', () => expectNoControlWords('outpost'));
});
